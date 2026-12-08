fn main() {
    tauri_build::build();
    let target_os = std::env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    if target_os == "ios" {
        println!("cargo:rerun-if-changed=src/speech_apple.m");
        println!("cargo:rerun-if-changed=src/pdf_apple.m");
        cc::Build::new()
            .file("src/speech_apple.m")
            .file("src/pdf_apple.m")
            .flag("-fobjc-arc")
            .compile("chiba_ios");
        println!("cargo:rustc-link-lib=framework=AVFoundation");
        println!("cargo:rustc-link-lib=framework=MediaPlayer");
        println!("cargo:rustc-link-lib=framework=UIKit");
        println!("cargo:rustc-link-lib=framework=CoreGraphics");
        println!("cargo:rustc-link-lib=framework=ImageIO");
        println!("cargo:rustc-link-lib=framework=PDFKit");
        println!("cargo:rustc-link-lib=framework=Foundation");
    } else if target_os == "macos" {
        println!("cargo:rerun-if-changed=src/speech_apple.m");
        println!("cargo:rerun-if-changed=src/pdf_apple.m");
        cc::Build::new()
            .file("src/speech_apple.m")
            .file("src/pdf_apple.m")
            .flag("-fobjc-arc")
            .compile("chiba_macos");
        println!("cargo:rustc-link-lib=framework=AVFoundation");
        println!("cargo:rustc-link-lib=framework=CoreGraphics");
        println!("cargo:rustc-link-lib=framework=ImageIO");
        println!("cargo:rustc-link-lib=framework=PDFKit");
        println!("cargo:rustc-link-lib=framework=Foundation");
    } else if target_os == "android" {
        let arch = std::env::var("CARGO_CFG_TARGET_ARCH").unwrap_or_default();
        if matches!(arch.as_str(), "aarch64" | "x86_64") {
            println!("cargo:rustc-cdylib-link-arg=-Wl,-z,max-page-size=16384");
        }
    }
}
