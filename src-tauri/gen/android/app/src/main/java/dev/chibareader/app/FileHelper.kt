package dev.chibareader.app

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.ImageDecoder
import android.net.Uri
import android.os.Build
import android.provider.OpenableColumns
import android.webkit.MimeTypeMap
import java.io.File
import java.io.FileInputStream
import java.io.FileNotFoundException
import java.io.FileOutputStream
import java.io.IOException
import java.io.InputStream
import java.util.Locale
import java.util.UUID
import kotlin.math.roundToInt

object FileHelper {
    data class CopyResult(
        val path: String,
        val displayName: String,
        val mimeType: String?,
    )

    private const val MAX_IMAGE_DIMENSION = 2048

    fun copyUriToInbox(context: Context, uri: Uri): String? {
        val scheme = uri.scheme?.lowercase(Locale.ROOT)
        if (scheme != "content" && scheme != "file") {
            return null
        }
        val inboxDir = File(context.cacheDir, "inbox")
        if (!inboxDir.exists() && !inboxDir.mkdirs()) {
            return null
        }

        val mimeType = safeMimeType(context, uri)
        val rawName = queryDisplayName(context, uri)
        val baseName = sanitizeFileName(rawName, mimeType)

        val uniqueName = "${UUID.randomUUID()}-$baseName"
        val partial = File(inboxDir, "$uniqueName.partial")
        var dest = File(inboxDir, uniqueName)

        try {
            openUriInputStream(context, uri)?.use { input ->
                FileOutputStream(partial).use { output ->
                    input.copyTo(output, bufferSize = 64 * 1024)
                    output.fd.sync()
                }
            } ?: return null

            // Ensure extensionless SAF URIs carry .epub or .pdf so Rust book detection accepts them.
            if (!hasBookExtension(dest.name)) {
                val inferredExt = inferBookExtension(partial, mimeType)
                if (inferredExt != null) {
                    dest = File(inboxDir, "${dest.name}.$inferredExt")
                }
            }

            if (dest.exists()) {
                dest.delete()
            }
            if (!partial.renameTo(dest)) {
                partial.delete()
                return null
            }
            return dest.absolutePath
        } catch (_: Exception) {
            partial.delete()
            return null
        }
    }

    @Throws(IOException::class)
    fun copyContentUri(context: Context, uriString: String, destDirPath: String): CopyResult {
        val uri = Uri.parse(uriString)
        val destDir = File(destDirPath)
        if (!destDir.exists() && !destDir.mkdirs()) {
            throw IOException("Could not create destination directory: $destDirPath")
        }

        val mimeType = safeMimeType(context, uri)
        val rawName = queryDisplayName(context, uri)
        val safeName = sanitizeFileName(rawName, mimeType)
        val destFile = uniqueFileInDir(destDir, safeName)
        val partial = File(destDir, ".${destFile.name}.${UUID.randomUUID()}.partial")

        try {
            val stream = openUriInputStream(context, uri)
                ?: throw FileNotFoundException("Unable to open URI: $uriString")
            stream.use { input ->
                FileOutputStream(partial).use { output ->
                    input.copyTo(output, bufferSize = 64 * 1024)
                    output.fd.sync()
                }
            }
            if (destFile.exists()) {
                destFile.delete()
            }
            if (!partial.renameTo(destFile)) {
                throw IOException("Failed to move copied file into place: ${destFile.absolutePath}")
            }
            return CopyResult(
                path = destFile.absolutePath,
                displayName = rawName ?: destFile.name,
                mimeType = mimeType,
            )
        } catch (t: Throwable) {
            partial.delete()
            if (t is IOException) throw t
            throw IOException(t.message ?: "Failed to copy URI", t)
        }
    }

    fun extractAsset(context: Context, assetPath: String, destPath: String): Boolean {
        val clean = assetPath.trimStart('/')
        if (clean.isEmpty()) return false

        val candidates = linkedSetOf(
            clean,
            "assets/$clean",
            "_up_/$clean",
            "assets/_up_/$clean",
        )
        if (clean.endsWith(".gz")) {
            val stripped = clean.removeSuffix(".gz")
            candidates.add(stripped)
            candidates.add("assets/$stripped")
            candidates.add("_up_/$stripped")
            candidates.add("assets/_up_/$stripped")
        }
        if (clean.endsWith("dictionary-en.tsv.gz")) {
            candidates.add("resources/dictionary-en.tsv")
            candidates.add("_up_/resources/dictionary-en.tsv")
            candidates.add("dictionary-en.tsv")
            candidates.add("resources/dictionary-en.tsv.gz")
            candidates.add("_up_/resources/dictionary-en.tsv.gz")
            candidates.add("dictionary-en.tsv.gz")
        } else {
            candidates.add("resources/dictionary-en.tsv")
            candidates.add("resources/dictionary-en.tsv.gz")
        }

        val destFile = File(destPath)
        val parent = destFile.parentFile
        if (parent != null && !parent.exists() && !parent.mkdirs()) {
            return false
        }

        for (candidate in candidates) {
            try {
                context.assets.open(candidate).use { input ->
                    val partial = File(parent ?: destFile.absoluteFile.parentFile, ".${destFile.name}.${UUID.randomUUID()}.partial")
                    try {
                        FileOutputStream(partial).use { output ->
                            input.copyTo(output, bufferSize = 64 * 1024)
                            output.fd.sync()
                        }
                        if (destFile.exists()) {
                            destFile.delete()
                        }
                        if (partial.renameTo(destFile)) {
                            return true
                        }
                    } catch (_: Throwable) {
                        partial.delete()
                        throw IOException("Failed to write extracted asset")
                    }
                    partial.delete()
                }
            } catch (_: IOException) {
                // Try next asset candidate.
            }
        }
        return false
    }

    fun decodeImageToJpeg(path: String, outJpgPath: String): Boolean {
        val inFile = File(path)
        if (!inFile.isFile) return false
        val outFile = File(outJpgPath)

        var bitmap: Bitmap? = null
        try {
            bitmap = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                val source = ImageDecoder.createSource(inFile)
                ImageDecoder.decodeBitmap(source) { decoder, info, _ ->
                    decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
                    val w = info.size.width
                    val h = info.size.height
                    val maxDim = maxOf(w, h)
                    if (maxDim > MAX_IMAGE_DIMENSION && w > 0 && h > 0) {
                        val scale = MAX_IMAGE_DIMENSION.toDouble() / maxDim.toDouble()
                        decoder.setTargetSize(
                            (w * scale).roundToInt().coerceAtLeast(1),
                            (h * scale).roundToInt().coerceAtLeast(1),
                        )
                    }
                }
            } else {
                decodeSampledBitmapLegacy(inFile)
            }
            if (bitmap == null) return false
            return writeBitmapJpegAtomically(bitmap, outFile, 90)
        } catch (_: Throwable) {
            return false
        } finally {
            bitmap?.recycle()
        }
    }

    fun writeBitmapJpegAtomically(bitmap: Bitmap, outFile: File, quality: Int): Boolean {
        val parent = outFile.parentFile
        if (parent != null && !parent.exists() && !parent.mkdirs()) {
            return false
        }
        val partial = File(parent ?: outFile.absoluteFile.parentFile, ".${outFile.name}.${UUID.randomUUID()}.partial")
        return try {
            FileOutputStream(partial).use { out ->
                if (!bitmap.compress(Bitmap.CompressFormat.JPEG, quality, out)) {
                    return false
                }
                out.flush()
                out.fd.sync()
            }
            if (outFile.exists()) {
                outFile.delete()
            }
            if (!partial.renameTo(outFile)) {
                partial.delete()
                false
            } else {
                true
            }
        } catch (_: Throwable) {
            partial.delete()
            false
        }
    }

    private fun decodeSampledBitmapLegacy(file: File): Bitmap? {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeFile(file.absolutePath, bounds)
        val w = bounds.outWidth
        val h = bounds.outHeight
        if (w <= 0 || h <= 0) return null

        var sampleSize = 1
        val maxDim = maxOf(w, h)
        while ((maxDim / sampleSize) > MAX_IMAGE_DIMENSION) {
            sampleSize *= 2
        }
        val opts = BitmapFactory.Options().apply { inSampleSize = sampleSize }
        return BitmapFactory.decodeFile(file.absolutePath, opts)
    }

    private fun openUriInputStream(context: Context, uri: Uri): InputStream? {
        if (uri.scheme.equals("file", ignoreCase = true)) {
            val filePath = uri.path ?: return null
            val f = File(filePath)
            return if (f.isFile) FileInputStream(f) else null
        }
        return context.contentResolver.openInputStream(uri)
    }

    private fun safeMimeType(context: Context, uri: Uri): String? {
        return try {
            context.contentResolver.getType(uri)
        } catch (_: Exception) {
            null
        }
    }

    private fun queryDisplayName(context: Context, uri: Uri): String? {
        if (uri.scheme.equals("content", ignoreCase = true)) {
            try {
                context.contentResolver.query(
                    uri,
                    arrayOf(OpenableColumns.DISPLAY_NAME),
                    null,
                    null,
                    null,
                )?.use { cursor ->
                    if (cursor.moveToFirst()) {
                        val idx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                        if (idx >= 0) {
                            val name = cursor.getString(idx)?.trim()
                            if (!name.isNullOrEmpty()) return name
                        }
                    }
                }
            } catch (_: Exception) {
                // Fall back to URI segment.
            }
        }
        return uri.lastPathSegment?.substringAfterLast('/')?.trim()?.takeIf { it.isNotEmpty() }
    }

    private fun sanitizeFileName(rawName: String?, mimeType: String?): String {
        var clean = (rawName ?: "")
            .replace('\u0000', '_')
            .replace('/', '_')
            .replace('\\', '_')
            .trim()
        while (clean.contains("..")) {
            clean = clean.replace("..", "_")
        }
        if (clean.isEmpty() || clean == ".") {
            clean = "file_${UUID.randomUUID()}"
        }
        if (!clean.contains('.') && !mimeType.isNullOrBlank()) {
            val ext = when (mimeType.lowercase(Locale.ROOT)) {
                "application/epub+zip" -> "epub"
                "application/pdf" -> "pdf"
                else -> MimeTypeMap.getSingleton().getExtensionFromMimeType(mimeType)
            }
            if (!ext.isNullOrBlank()) {
                clean = "$clean.$ext"
            }
        }
        return clean
    }

    private fun uniqueFileInDir(dir: File, fileName: String): File {
        val candidate = File(dir, fileName)
        if (!candidate.exists()) return candidate
        return File(dir, "${UUID.randomUUID()}-$fileName")
    }

    private fun hasBookExtension(name: String): Boolean {
        val lower = name.lowercase(Locale.ROOT)
        return lower.endsWith(".epub") || lower.endsWith(".pdf")
    }

    private fun inferBookExtension(file: File, mimeType: String?): String? {
        val mime = mimeType?.lowercase(Locale.ROOT)
        if (mime == "application/pdf") return "pdf"
        if (mime == "application/epub+zip") return "epub"
        return try {
            val buf = ByteArray(1024)
            val n = FileInputStream(file).use { it.read(buf) }
            if (n >= 5) {
                val head = String(buf, 0, minOf(n, 1024), Charsets.ISO_8859_1)
                when {
                    head.contains("%PDF-") -> "pdf"
                    n >= 4 && buf[0] == 'P'.code.toByte() && buf[1] == 'K'.code.toByte() &&
                        buf[2].toInt() == 3 && buf[3].toInt() == 4 -> "epub"
                    else -> null
                }
            } else {
                null
            }
        } catch (_: Exception) {
            null
        }
    }
}
