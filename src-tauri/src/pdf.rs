//! PDF inspection, metadata, cover rendering, and text extraction.
//! Apple (iOS & macOS) uses CoreGraphics + PDFKit (`pdf_apple.m`); other desktops fall back
//! cleanly and rely on PDF.js in the frontend for rendering and in-book search.

use std::fs::File;
use std::io::Read;
use std::path::Path;

use crate::library::EpubMeta;

const THUMB_HEIGHT: i32 = 420;

pub fn is_pdf_ext(path: &Path) -> bool {
    path.extension()
        .is_some_and(|e| e.eq_ignore_ascii_case("pdf"))
}

pub fn is_book_ext(path: &Path) -> bool {
    path.extension()
        .is_some_and(|e| e.eq_ignore_ascii_case("epub") || e.eq_ignore_ascii_case("pdf"))
}

/// Check the PDF header magic (`%PDF-`) within the first 1024 bytes.
pub fn looks_like_pdf_bytes(bytes: &[u8]) -> bool {
    let head = &bytes[..bytes.len().min(1024)];
    head.windows(5).any(|w| w == b"%PDF-")
}

/// Check whether a file on disk looks like a PDF by inspecting its header.
pub fn looks_like_pdf(path: &Path) -> std::io::Result<bool> {
    let mut buf = [0u8; 1024];
    let n = File::open(path)?.read(&mut buf)?;
    Ok(looks_like_pdf_bytes(&buf[..n]))
}

#[cfg(any(target_os = "ios", target_os = "macos"))]
mod apple {
    use std::ffi::{CStr, CString, c_char, c_int};
    use std::path::Path;

    unsafe extern "C" {
        fn chiba_pdf_meta_json(path: *const c_char) -> *mut c_char;
        fn chiba_pdf_render_cover(
            pdf_path: *const c_char,
            out_jpg_path: *const c_char,
            target_height: c_int,
        ) -> bool;
        fn chiba_pdf_extract_pages_json(path: *const c_char) -> *mut c_char;
        fn chiba_pdf_free_str(s: *mut c_char);
    }

    #[derive(serde::Deserialize)]
    struct RawMeta {
        title: Option<String>,
        author: Option<String>,
        description: Option<String>,
    }

    pub fn meta(path: &Path) -> Option<crate::library::EpubMeta> {
        let c_path = CString::new(path.to_string_lossy().as_bytes()).ok()?;
        let ptr = unsafe { chiba_pdf_meta_json(c_path.as_ptr()) };
        if ptr.is_null() {
            return None;
        }
        let parsed = unsafe { CStr::from_ptr(ptr) }
            .to_str()
            .ok()
            .and_then(|s| serde_json::from_str::<RawMeta>(s).ok());
        unsafe { chiba_pdf_free_str(ptr) };
        parsed.map(|r| crate::library::EpubMeta {
            title: r.title,
            authors: r.author.into_iter().collect(),
            description: r.description,
            ..Default::default()
        })
    }

    pub fn render_cover(pdf_path: &Path, out_jpg: &Path, target_height: i32) -> bool {
        let Ok(c_in) = CString::new(pdf_path.to_string_lossy().as_bytes()) else {
            return false;
        };
        let Ok(c_out) = CString::new(out_jpg.to_string_lossy().as_bytes()) else {
            return false;
        };
        if let Some(parent) = out_jpg.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        unsafe { chiba_pdf_render_cover(c_in.as_ptr(), c_out.as_ptr(), target_height) }
    }

    pub fn extract_pages(path: &Path) -> Option<Vec<String>> {
        let c_path = CString::new(path.to_string_lossy().as_bytes()).ok()?;
        let ptr = unsafe { chiba_pdf_extract_pages_json(c_path.as_ptr()) };
        if ptr.is_null() {
            return None;
        }
        let parsed = unsafe { CStr::from_ptr(ptr) }
            .to_str()
            .ok()
            .and_then(|s| serde_json::from_str::<Vec<String>>(s).ok());
        unsafe { chiba_pdf_free_str(ptr) };
        parsed
    }
}

/// Lightweight fallback Info-dict scanner for non-Apple platforms.
#[cfg_attr(any(target_os = "ios", target_os = "macos"), allow(dead_code))]
fn fallback_info_field(raw: &[u8], key: &str) -> Option<String> {
    let text = String::from_utf8_lossy(raw);
    let needle = format!("/{key}");
    let idx = text.find(&needle)?;
    let rest = text[idx + needle.len()..].trim_start();
    let after = rest.strip_prefix('(')?;
    let mut out = String::new();
    let mut escaped = false;
    for ch in after.chars() {
        if escaped {
            out.push(ch);
            escaped = false;
            continue;
        }
        if ch == '\\' {
            escaped = true;
        } else if ch == ')' {
            let clean = out.trim().to_owned();
            return (!clean.is_empty()).then_some(clean);
        } else {
            out.push(ch);
        }
    }
    None
}

/// Validate a PDF file and read its basic metadata.
pub fn read_pdf_meta(path: &Path) -> Result<EpubMeta, String> {
    if !looks_like_pdf(path).map_err(|e| e.to_string())? {
        return Err("Missing %PDF- header".into());
    }
    #[cfg(any(target_os = "ios", target_os = "macos"))]
    if let Some(meta) = apple::meta(path) {
        return Ok(meta);
    }
    let mut raw = Vec::new();
    let mut f = File::open(path).map_err(|e| e.to_string())?;
    let limit = 256 * 1024;
    (&mut f)
        .take(limit as u64)
        .read_to_end(&mut raw)
        .map_err(|e| e.to_string())?;
    let title = fallback_info_field(&raw, "Title");
    let author = fallback_info_field(&raw, "Author");
    Ok(EpubMeta {
        title,
        authors: author.into_iter().collect(),
        ..Default::default()
    })
}

/// Render page 1 of a PDF into a JPEG thumbnail on disk.
pub fn write_pdf_cover(pdf_path: &Path, out_jpg: &Path) -> bool {
    #[cfg(any(target_os = "ios", target_os = "macos"))]
    {
        apple::render_cover(pdf_path, out_jpg, THUMB_HEIGHT)
    }
    #[cfg(target_os = "android")]
    {
        crate::android_bridge::pdf_render_cover(pdf_path, out_jpg, THUMB_HEIGHT)
    }
    #[cfg(not(any(target_os = "ios", target_os = "macos", target_os = "android")))]
    {
        let _ = (pdf_path, out_jpg, THUMB_HEIGHT);
        false
    }
}

/// Extract plain text per page (`0..numPages`) for library/in-book indexing when available.
pub fn extract_pdf_pages(path: &Path) -> Option<Vec<String>> {
    #[cfg(any(target_os = "ios", target_os = "macos"))]
    {
        apple::extract_pages(path)
    }
    #[cfg(not(any(target_os = "ios", target_os = "macos")))]
    {
        let _ = path;
        None
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::path::PathBuf;

    /// Write a valid minimal 1-page PDF with /Title and rendered text for unit tests.
    pub(crate) fn write_test_pdf(path: &Path, title: &str, body_text: &str) {
        let stream = format!("BT /F1 18 Tf 72 700 Td ({body_text}) Tj ET");
        let objs = [
            "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n".to_string(),
            "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n".to_string(),
            "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n".to_string(),
            format!(
                "4 0 obj\n<< /Length {} >>\nstream\n{stream}\nendstream\nendobj\n",
                stream.len()
            ),
            "5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n".to_string(),
            format!(
                "6 0 obj\n<< /Title ({title}) /Author (Test Author) >>\nendobj\n"
            ),
        ];
        let mut pdf = String::from("%PDF-1.4\n");
        let mut offsets = Vec::with_capacity(objs.len());
        for obj in &objs {
            offsets.push(pdf.len());
            pdf.push_str(obj);
        }
        let xref = pdf.len();
        pdf.push_str(&format!(
            "xref\n0 {}\n0000000000 65535 f \n",
            objs.len() + 1
        ));
        for off in offsets {
            pdf.push_str(&format!("{off:010} 00000 n \n"));
        }
        pdf.push_str(&format!(
            "trailer\n<< /Size {} /Root 1 0 R /Info 6 0 R >>\nstartxref\n{xref}\n%%EOF\n",
            objs.len() + 1
        ));
        std::fs::write(path, pdf.as_bytes()).unwrap();
    }

    fn temp_path(name: &str) -> PathBuf {
        std::env::temp_dir().join(format!("chiba-pdf-{name}-{}.pdf", crate::store::now()))
    }

    #[test]
    fn detects_pdf_header_and_metadata() {
        let p = temp_path("meta");
        write_test_pdf(&p, "Sample PDF Book", "Hello PDF World");
        assert!(looks_like_pdf(&p).unwrap());
        let meta = read_pdf_meta(&p).unwrap();
        assert_eq!(meta.title.as_deref(), Some("Sample PDF Book"));
        assert_eq!(meta.authors, vec!["Test Author"]);
        std::fs::remove_file(&p).ok();
    }

    #[cfg(any(target_os = "ios", target_os = "macos"))]
    #[test]
    fn renders_cover_and_extracts_text_on_apple() {
        let p = temp_path("apple");
        let jpg = p.with_extension("jpg");
        write_test_pdf(&p, "Rendered PDF", "Page one text");
        assert!(write_pdf_cover(&p, &jpg));
        assert!(jpg.is_file());
        assert!(std::fs::metadata(&jpg).unwrap().len() > 100);
        let pages = extract_pdf_pages(&p).unwrap();
        assert_eq!(pages.len(), 1);
        assert!(pages[0].contains("Page one text"), "{pages:?}");
        std::fs::remove_file(&p).ok();
        std::fs::remove_file(&jpg).ok();
    }
}
