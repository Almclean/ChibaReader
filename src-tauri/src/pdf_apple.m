#import <CoreGraphics/CoreGraphics.h>
#import <Foundation/Foundation.h>
#import <ImageIO/ImageIO.h>
#import <PDFKit/PDFKit.h>

#include <stdbool.h>
#include <stdlib.h>
#include <string.h>

static NSString *chibaCleanString(NSString *s) {
  if (!s) return nil;
  NSString *trimmed =
      [s stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
  return trimmed.length > 0 ? trimmed : nil;
}

static NSString *chibaPdfInfoString(CGPDFDictionaryRef info, const char *key) {
  if (!info) return nil;
  CGPDFStringRef str = NULL;
  if (!CGPDFDictionaryGetString(info, key, &str) || !str) return nil;
  CFStringRef cfStr = CGPDFStringCopyTextString(str);
  if (!cfStr) return nil;
  NSString *ns = CFBridgingRelease(cfStr);
  return chibaCleanString(ns);
}

char *chiba_pdf_meta_json(const char *path) {
  if (!path) return NULL;
  @autoreleasepool {
    NSString *nsPath = [NSString stringWithUTF8String:path];
    if (!nsPath) return NULL;
    NSURL *url = [NSURL fileURLWithPath:nsPath];
    CGPDFDocumentRef doc = CGPDFDocumentCreateWithURL((__bridge CFURLRef)url);
    if (!doc) return NULL;

    size_t pages = CGPDFDocumentGetNumberOfPages(doc);
    CGPDFDictionaryRef info = CGPDFDocumentGetInfo(doc);
    NSMutableDictionary *out = [NSMutableDictionary dictionary];
    out[@"pages"] = @(pages);
    NSString *title = chibaPdfInfoString(info, "Title");
    NSString *author = chibaPdfInfoString(info, "Author");
    NSString *subject = chibaPdfInfoString(info, "Subject");
    if (title) out[@"title"] = title;
    if (author) out[@"author"] = author;
    if (subject) out[@"description"] = subject;

    CGPDFDocumentRelease(doc);

    NSData *data = [NSJSONSerialization dataWithJSONObject:out options:0 error:nil];
    if (!data) return NULL;
    NSString *json = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
    return json ? strdup(json.UTF8String) : NULL;
  }
}

bool chiba_pdf_render_cover(const char *pdf_path, const char *out_jpg_path, int target_height) {
  if (!pdf_path || !out_jpg_path || target_height <= 0) return false;
  @autoreleasepool {
    NSString *inNs = [NSString stringWithUTF8String:pdf_path];
    NSString *outNs = [NSString stringWithUTF8String:out_jpg_path];
    if (!inNs || !outNs) return false;

    NSURL *inUrl = [NSURL fileURLWithPath:inNs];
    CGPDFDocumentRef doc = CGPDFDocumentCreateWithURL((__bridge CFURLRef)inUrl);
    if (!doc) return false;

    CGPDFPageRef page = CGPDFDocumentGetPage(doc, 1);
    if (!page) {
      CGPDFDocumentRelease(doc);
      return false;
    }

    CGRect box = CGPDFPageGetBoxRect(page, kCGPDFCropBox);
    if (box.size.width <= 0 || box.size.height <= 0) {
      box = CGPDFPageGetBoxRect(page, kCGPDFMediaBox);
    }
    if (box.size.width <= 0 || box.size.height <= 0) {
      CGPDFDocumentRelease(doc);
      return false;
    }

    int rot = CGPDFPageGetRotationAngle(page);
    CGFloat pageW = (rot == 90 || rot == 270) ? box.size.height : box.size.width;
    CGFloat pageH = (rot == 90 || rot == 270) ? box.size.width : box.size.height;
    int h = target_height;
    int w = (int)llround((pageW / pageH) * (CGFloat)h);
    if (w < 60) w = 60;
    if (w > 600) w = 600;

    CGColorSpaceRef cs = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    if (!cs) {
      CGPDFDocumentRelease(doc);
      return false;
    }
    CGContextRef ctx = CGBitmapContextCreate(
        NULL, (size_t)w, (size_t)h, 8, 0, cs, (CGBitmapInfo)kCGImageAlphaPremultipliedLast);
    CGColorSpaceRelease(cs);
    if (!ctx) {
      CGPDFDocumentRelease(doc);
      return false;
    }

    CGRect dest = CGRectMake(0, 0, (CGFloat)w, (CGFloat)h);
    CGContextSetRGBFillColor(ctx, 1.0, 1.0, 1.0, 1.0);
    CGContextFillRect(ctx, dest);

    CGAffineTransform tx = CGPDFPageGetDrawingTransform(page, kCGPDFCropBox, dest, 0, true);
    CGContextSaveGState(ctx);
    CGContextConcatCTM(ctx, tx);
    CGContextDrawPDFPage(ctx, page);
    CGContextRestoreGState(ctx);

    CGImageRef image = CGBitmapContextCreateImage(ctx);
    CGContextRelease(ctx);
    CGPDFDocumentRelease(doc);
    if (!image) return false;

    NSURL *outUrl = [NSURL fileURLWithPath:outNs];
    CGImageDestinationRef destRef = CGImageDestinationCreateWithURL(
        (__bridge CFURLRef)outUrl, CFSTR("public.jpeg"), 1, NULL);
    if (!destRef) {
      CGImageRelease(image);
      return false;
    }
    NSDictionary *props = @{(__bridge NSString *)kCGImageDestinationLossyCompressionQuality : @(0.85)};
    CGImageDestinationAddImage(destRef, image, (__bridge CFDictionaryRef)props);
    bool ok = CGImageDestinationFinalize(destRef);
    CFRelease(destRef);
    CGImageRelease(image);
    return ok;
  }
}

char *chiba_pdf_extract_pages_json(const char *path) {
  if (!path) return NULL;
  @autoreleasepool {
    NSString *nsPath = [NSString stringWithUTF8String:path];
    if (!nsPath) return NULL;
    NSURL *url = [NSURL fileURLWithPath:nsPath];
    PDFDocument *doc = [[PDFDocument alloc] initWithURL:url];
    if (!doc || doc.isLocked) return NULL;

    NSUInteger count = doc.pageCount;
    NSMutableArray<NSString *> *pages = [NSMutableArray arrayWithCapacity:count];
    NSCharacterSet *ws = [NSCharacterSet whitespaceAndNewlineCharacterSet];
    for (NSUInteger i = 0; i < count; i++) {
      PDFPage *page = [doc pageAtIndex:i];
      NSString *raw = page.string ?: @"";
      NSArray<NSString *> *parts =
          [raw componentsSeparatedByCharactersInSet:ws];
      NSPredicate *nonEmpty = [NSPredicate predicateWithFormat:@"length > 0"];
      NSString *clean = [[parts filteredArrayUsingPredicate:nonEmpty] componentsJoinedByString:@" "];
      [pages addObject:clean ?: @""];
    }

    NSData *data = [NSJSONSerialization dataWithJSONObject:pages options:0 error:nil];
    if (!data) return NULL;
    NSString *json = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
    return json ? strdup(json.UTF8String) : NULL;
  }
}

void chiba_pdf_free_str(char *s) {
  free(s);
}
