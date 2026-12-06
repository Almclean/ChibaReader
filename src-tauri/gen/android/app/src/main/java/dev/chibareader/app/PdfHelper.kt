package dev.chibareader.app

import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.pdf.PdfRenderer
import android.os.ParcelFileDescriptor
import java.io.File
import kotlin.math.roundToInt

object PdfHelper {
    fun renderCover(pdfPath: String, outJpgPath: String, targetHeight: Int): Boolean {
        if (targetHeight <= 0) return false
        val inFile = File(pdfPath)
        if (!inFile.isFile) return false
        val outFile = File(outJpgPath)

        return try {
            ParcelFileDescriptor.open(inFile, ParcelFileDescriptor.MODE_READ_ONLY).use { pfd ->
                PdfRenderer(pfd).use { renderer ->
                    if (renderer.pageCount <= 0) return false
                    renderer.openPage(0).use { page ->
                        val pageW = page.width.toFloat()
                        val pageH = page.height.toFloat()
                        if (pageW <= 0f || pageH <= 0f) return false

                        val h = targetHeight.coerceAtLeast(1)
                        val w = ((pageW / pageH) * h).roundToInt().coerceIn(60, 600)
                        val bitmap = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
                        try {
                            bitmap.eraseColor(Color.WHITE)
                            page.render(bitmap, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
                            FileHelper.writeBitmapJpegAtomically(bitmap, outFile, 85)
                        } finally {
                            bitmap.recycle()
                        }
                    }
                }
            }
        } catch (_: Throwable) {
            false
        }
    }
}
