#import <Cocoa/Cocoa.h>
#import <CoreGraphics/CoreGraphics.h>
#import <CoreServices/CoreServices.h>
#import <Carbon/Carbon.h>
#include <stdatomic.h>
#include <stdlib.h>
#include <string.h>

static EventHotKeyRef shipshakCaptureHotKey = NULL;
static EventHandlerRef shipshakCaptureHandler = NULL;
static void (*shipshakCaptureCallback)(void) = NULL;

static OSStatus shipshakCaptureHotKeyEvent(EventHandlerCallRef next, EventRef event, void *context) {
    if (GetEventClass(event) != kEventClassKeyboard || GetEventKind(event) != kEventHotKeyPressed) return eventNotHandledErr;
    EventHotKeyID identifier = {0};
    if (GetEventParameter(event, kEventParamDirectObject, typeEventHotKeyID, NULL,
                          sizeof(identifier), NULL, &identifier) != noErr ||
        identifier.signature != 'PNSP' || identifier.id != 1 || !shipshakCaptureCallback) return eventNotHandledErr;
    shipshakCaptureCallback();
    return noErr;
}

int shipshak_macos_capture_hotkey_start(void (*callback)(void)) {
    if (!NSThread.isMainThread || !callback || shipshakCaptureHotKey) return -1;
    EventTypeSpec type = {kEventClassKeyboard, kEventHotKeyPressed};
    OSStatus status = InstallApplicationEventHandler(shipshakCaptureHotKeyEvent, 1, &type, NULL, &shipshakCaptureHandler);
    if (status != noErr) return (int)status;
    EventHotKeyID identifier = {'PNSP', 1};
    status = RegisterEventHotKey(kVK_ANSI_9, cmdKey, identifier,
                                GetApplicationEventTarget(), kEventHotKeyExclusive, &shipshakCaptureHotKey);
    if (status != noErr) {
        RemoveEventHandler(shipshakCaptureHandler);
        shipshakCaptureHandler = NULL;
        return (int)status;
    }
    shipshakCaptureCallback = callback;
    return 0;
}

void shipshak_macos_capture_hotkey_stop(void) {
    if (!NSThread.isMainThread) return;
    if (shipshakCaptureHotKey) { UnregisterEventHotKey(shipshakCaptureHotKey); shipshakCaptureHotKey = NULL; }
    if (shipshakCaptureHandler) { RemoveEventHandler(shipshakCaptureHandler); shipshakCaptureHandler = NULL; }
    shipshakCaptureCallback = NULL;
}

typedef struct { int x, y; unsigned int width, height; unsigned char *pixels; size_t length; } ShipshakCapture;
int shipshak_macos_capture(ShipshakCapture *frame) {
    @autoreleasepool {
        if (!CGPreflightScreenCaptureAccess()) { CGRequestScreenCaptureAccess(); return -2; }
        CGDirectDisplayID displays[32]; uint32_t count = 0;
        if (CGGetActiveDisplayList(32, displays, &count) != kCGErrorSuccess || count == 0) return -1;
        CGRect bounds = CGRectNull;
        for (uint32_t i=0; i<count; i++) bounds = CGRectUnion(bounds, CGDisplayBounds(displays[i]));
        if (bounds.size.width <= 0 || bounds.size.height <= 0 || bounds.size.width * bounds.size.height > 32000000) return -3;
        CGImageRef image = CGWindowListCreateImage(bounds, kCGWindowListOptionOnScreenOnly, kCGNullWindowID, kCGWindowImageNominalResolution);
        if (!image) return -1;
        size_t width = CGImageGetWidth(image), height = CGImageGetHeight(image);
        if (!width || !height || width * height > 32000000) { CGImageRelease(image); return -3; }
        unsigned char *pixels = calloc(width * height, 4);
        CGColorSpaceRef colors = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
        CGContextRef context = pixels ? CGBitmapContextCreate(pixels, width, height, 8, width*4, colors, kCGImageAlphaPremultipliedFirst | kCGBitmapByteOrder32Little) : NULL;
        CGColorSpaceRelease(colors);
        if (!context) { free(pixels); CGImageRelease(image); return -1; }
        CGContextDrawImage(context, CGRectMake(0, 0, width, height), image);
        CGContextRelease(context); CGImageRelease(image);
        frame->x=bounds.origin.x; frame->y=bounds.origin.y; frame->width=width; frame->height=height; frame->pixels=pixels; frame->length=width*height*4;
        return 1;
    }
}


/* One window only, cropped to a rectangle in global points; premultiplied BGRA. */
unsigned char *shipshak_macos_window(unsigned int window, int x, int y, unsigned int width, unsigned int height, size_t *length) {
    @autoreleasepool {
        if (!window || !CGPreflightScreenCaptureAccess()) return NULL;
        CGImageRef image = CGWindowListCreateImage(CGRectMake(x, y, width, height), kCGWindowListOptionIncludingWindow, window,
                                                   kCGWindowImageBoundsIgnoreFraming | kCGWindowImageNominalResolution);
        if (!image) return NULL;
        if (CGImageGetWidth(image) != width || CGImageGetHeight(image) != height) { CGImageRelease(image); return NULL; }
        unsigned char *pixels = calloc((size_t)width * height, 4);
        CGColorSpaceRef colors = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
        CGContextRef context = pixels ? CGBitmapContextCreate(pixels, width, height, 8, (size_t)width*4, colors, kCGImageAlphaPremultipliedFirst | kCGBitmapByteOrder32Little) : NULL;
        CGColorSpaceRelease(colors);
        if (!context) { free(pixels); CGImageRelease(image); return NULL; }
        CGContextDrawImage(context, CGRectMake(0, 0, width, height), image);
        CGContextRelease(context); CGImageRelease(image);
        *length = (size_t)width * height * 4;
        return pixels;
    }
}

void shipshak_free(void *pointer) { free(pointer); }
unsigned char *shipshak_regions(size_t *length) {
    @autoreleasepool {
        NSArray *raw = CFBridgingRelease(CGWindowListCopyWindowInfo(kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements, kCGNullWindowID));
        NSMutableArray *windows = [NSMutableArray array];
        for (NSDictionary *item in raw) {
            if ([item[(id)kCGWindowLayer] intValue] != 0) continue;
            CGRect rect;
            if (!CGRectMakeWithDictionaryRepresentation((__bridge CFDictionaryRef)item[(id)kCGWindowBounds], &rect)) continue;
            if (rect.size.width < 2 || rect.size.height < 2) continue;
            [windows addObject:@{@"x":@((int)rect.origin.x),@"y":@((int)rect.origin.y),@"w":@((int)rect.size.width),@"h":@((int)rect.size.height),@"title":item[(id)kCGWindowName] ?: @"",@"handle":item[(id)kCGWindowNumber] ?: @0}];
            if (windows.count >= 4096) break;
        }
        __block NSMutableArray *monitors;
        void (^readScreens)(void) = ^{
            monitors = [NSMutableArray array];
            CGFloat top = CGDisplayBounds(CGMainDisplayID()).size.height;
            for (NSScreen *screen in NSScreen.screens) {
                NSRect r = screen.visibleFrame;
                [monitors addObject:@{@"x":@((int)r.origin.x),@"y":@((int)(top-NSMaxY(r))),@"w":@((int)r.size.width),@"h":@((int)r.size.height)}];
            }
        };
        if (NSThread.isMainThread) readScreens(); else dispatch_sync(dispatch_get_main_queue(), readScreens);
        NSData *data = [NSJSONSerialization dataWithJSONObject:@{@"windows":windows,@"monitors":monitors} options:0 error:NULL];
        if (!data || data.length > 2097152) return NULL;
        unsigned char *output = malloc(data.length);
        if (!output) return NULL;
        memcpy(output, data.bytes, data.length); *length=data.length; return output;
    }
}
