#import <AppKit/AppKit.h>
#import <ScreenCaptureKit/ScreenCaptureKit.h>
#import <CoreGraphics/CoreGraphics.h>
#include <unistd.h>

typedef struct { int32_t x, y, w, h; } Bounds;
typedef void (*EmitBounds)(void *, Bounds);
typedef bool (*EmitFrame)(void *, Bounds, size_t, size_t, const unsigned char *);
static Bounds bounds(CGRect b) {
    return (Bounds){(int32_t)round(b.origin.x), (int32_t)round(b.origin.y),
                    (int32_t)round(b.size.width), (int32_t)round(b.size.height)};
}
static void main_sync(dispatch_block_t work) {
    if ([NSThread isMainThread]) work();
    else dispatch_sync(dispatch_get_main_queue(),work);
}
void az_displays(void *ctx, EmitBounds emit) {
    uint32_t count = 0;
    CGDirectDisplayID ids[32];
    if (CGGetActiveDisplayList(32,ids,&count) != kCGErrorSuccess) return;
    for(uint32_t i=0;i<count;i++){
        if(CGDisplayMirrorsDisplay(ids[i]) == kCGNullDirectDisplay)
            emit(ctx,bounds(CGDisplayBounds(ids[i])));
    }
}
Bounds az_cursor(void) {
    CGEventRef event = CGEventCreate(NULL);
    if (!event) return (Bounds){0};
    CGPoint pos = CGEventGetLocation(event);
    CFRelease(event);
    return (Bounds){(int32_t)pos.x,(int32_t)pos.y,0,0};
}
uintptr_t az_foreground(void) {
    __block pid_t pid=0;
    main_sync(^{pid=NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier;});
    return (uintptr_t)pid;
}
void az_restore(uintptr_t pid) {
    main_sync(^{
        if (pid && NSApp.isActive && (pid_t)pid!=getpid()) {
            NSRunningApplication *app=[NSRunningApplication runningApplicationWithProcessIdentifier:(pid_t)pid];
            [app activateWithOptions:0];
        }
    });
}
Bounds az_position(void *handle, Bounds input, bool set) {
    __block Bounds result;
    main_sync(^{
        NSWindow *window=(__bridge NSWindow *)handle;
        CGFloat top=CGDisplayBounds(CGMainDisplayID()).size.height;
        if (set) {
            window.level=NSStatusWindowLevel+1;
            window.collectionBehavior=NSWindowCollectionBehaviorCanJoinAllSpaces |
                NSWindowCollectionBehaviorFullScreenAuxiliary | NSWindowCollectionBehaviorStationary;
            [window setFrame:NSMakeRect(input.x,top-input.y-input.h,input.w,input.h) display:YES];
        }
        NSRect frame=window.frame;
        frame.origin.y=top-NSMaxY(frame);
        result=bounds(frame);
    });
    return result;
}
// This entry is always called by the capture worker. Completion handlers own only
// Objective-C storage, never the caller's context after timeout.
int az_grab(void *ctx, EmitBounds emitWindow, EmitFrame emitFrame) {
    @autoreleasepool {
        if(!CGPreflightScreenCaptureAccess() && !CGRequestScreenCaptureAccess()) return 1;
        NSArray *windows = CFBridgingRelease(CGWindowListCopyWindowInfo(
            kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements,kCGNullWindowID));
        for (NSDictionary *window in windows) {
            if ([window[(__bridge NSString*)kCGWindowLayer] intValue] != 0) continue;
            CGRect rect;
            if (CGRectMakeWithDictionaryRepresentation((__bridge CFDictionaryRef)window[(__bridge NSString*)kCGWindowBounds],&rect)
                && rect.size.width>=28 && rect.size.height>=24) emitWindow(ctx,bounds(rect));
        }
        dispatch_time_t deadline=dispatch_time(DISPATCH_TIME_NOW, 4*NSEC_PER_SEC);
        dispatch_semaphore_t ready=dispatch_semaphore_create(0);
        __block SCShareableContent *content=nil;
        [SCShareableContent getShareableContentExcludingDesktopWindows:NO onScreenWindowsOnly:YES
            completionHandler:^(SCShareableContent *c,NSError *error){
                content=c; dispatch_semaphore_signal(ready);
            }];
        if(dispatch_semaphore_wait(ready,deadline)!=0 || !content.displays.count) return 2;
        dispatch_group_t group=dispatch_group_create();
        NSMutableDictionary *images=[NSMutableDictionary dictionary];
        for(SCDisplay *d in content.displays) {
            if(CGDisplayMirrorsDisplay(d.displayID)!=kCGNullDirectDisplay) continue;
            SCContentFilter *filter=[[SCContentFilter alloc] initWithDisplay:d excludingWindows:@[]];
            SCStreamConfiguration *config=[SCStreamConfiguration new];
            CGFloat factor=filter.pointPixelScale;
            if(factor<1) factor=1;
            config.width=(size_t)round(d.frame.size.width*factor);
            config.height=(size_t)round(d.frame.size.height*factor);
            config.showsCursor=NO;
            if(config.width>16384 || config.height>16384 || config.width*config.height>67108864) return 3;
            dispatch_group_enter(group);
            [SCScreenshotManager captureImageWithFilter:filter configuration:config completionHandler:^(CGImageRef frame,NSError *error){
                if(frame) @synchronized(images){images[@(d.displayID)]=(__bridge id)frame;}
                dispatch_group_leave(group);
            }];
        }
        if(dispatch_group_wait(group,deadline)!=0) return 2;
        for(SCDisplay *d in content.displays){
            if(CGDisplayMirrorsDisplay(d.displayID)!=kCGNullDirectDisplay) continue;
            CGImageRef image=(__bridge CGImageRef)images[@(d.displayID)];
            if(!image) return 2;
            size_t width=CGImageGetWidth(image),height=CGImageGetHeight(image);
            if(width>16384||height>16384||width*height>67108864) return 3;
            CGColorSpaceRef srgb=CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
            CGContextRef context=CGBitmapContextCreate(NULL,width,height,8,width*4,srgb,
                kCGImageAlphaPremultipliedLast|kCGBitmapByteOrder32Big);
            CGColorSpaceRelease(srgb);
            if(!context) return 3;
            CGContextDrawImage(context,CGRectMake(0,0,width,height),image);
            bool ok=emitFrame(ctx,bounds(CGDisplayBounds(d.displayID)),width,height,CGBitmapContextGetData(context));
            CGContextRelease(context);
            if(!ok) return 3;
        }
        return 0;
    }
}

#import <Vision/Vision.h>
#import <ApplicationServices/ApplicationServices.h>
typedef void (*EmitLine)(void *, const char *, float, float, float, float, float);
bool az_vision(void *ctx, const uint8_t *rgba, size_t width, size_t height, EmitLine emit) {
    @autoreleasepool {
        CGColorSpaceRef cs=CGColorSpaceCreateDeviceRGB();
        CGDataProviderRef provider=CGDataProviderCreateWithData(NULL,rgba,width*height*4,NULL);
        CGImageRef image=CGImageCreate(width,height,8,32,width*4,cs,kCGImageAlphaPremultipliedLast|kCGBitmapByteOrder32Big,provider,NULL,false,kCGRenderingIntentDefault);
        CGDataProviderRelease(provider); CGColorSpaceRelease(cs);
        if (!image) return false;
        VNImageRequestHandler *handler=[[VNImageRequestHandler alloc] initWithCGImage:image options:@{}];
        CGImageRelease(image);
        VNRecognizeTextRequest *request=[VNRecognizeTextRequest new];
        request.recognitionLevel=VNRequestTextRecognitionLevelAccurate;
        request.recognitionLanguages=@[@"zh-Hans",@"en-US"];
        request.usesLanguageCorrection=NO;
        NSError *error=nil;
        if (![handler performRequests:@[request] error:&error]) return false;
        for (VNRecognizedTextObservation *line in request.results) {
            VNRecognizedText *result=[line topCandidates:1].firstObject;
            if (!result.string.length) continue;
            CGRect b=line.boundingBox;
            emit(ctx,result.string.UTF8String,CGRectGetMinX(b)*width,(1-CGRectGetMaxY(b))*height,b.size.width*width,b.size.height*height,result.confidence);
        }
        return true;
    }
}
bool az_access(bool prompt) {
    @autoreleasepool {
        if (!prompt) return AXIsProcessTrusted();
        return AXIsProcessTrustedWithOptions((__bridge CFDictionaryRef)@{(__bridge NSString *)kAXTrustedCheckOptionPrompt:@YES});
    }
}
size_t az_controls(Bounds root,int32_t x,int32_t y,Bounds *items,size_t limit){
    @autoreleasepool {
        if (!AXIsProcessTrusted()) return 0;
        NSArray *windows=CFBridgingRelease(CGWindowListCopyWindowInfo(kCGWindowListOptionOnScreenOnly|kCGWindowListExcludeDesktopElements,kCGNullWindowID));
        pid_t pid=0;
        for(NSDictionary *window in windows){
            if([window[(__bridge NSString*)kCGWindowLayer] intValue]!=0) continue;
            CGRect r;
            if (!CGRectMakeWithDictionaryRepresentation((__bridge CFDictionaryRef)window[(__bridge NSString*)kCGWindowBounds],&r)) continue;
            Bounds b=bounds(r);
            if(b.x!=root.x||b.y!=root.y||b.w!=root.w||b.h!=root.h) continue;
            pid=[window[(__bridge NSString*)kCGWindowOwnerPID] intValue];
            break;
        }
        if(pid<=0||pid==getpid())return 0;
        AXUIElementRef app=AXUIElementCreateApplication(pid), el=NULL;
        AXUIElementSetMessagingTimeout(app,.12);
        AXUIElementCopyElementAtPosition(app,x,y,&el); CFRelease(app);
        size_t count=0;
        for(int i=0;el&&count<limit&&i<15;i++){
            AXUIElementSetMessagingTimeout(el,.08);
            CFTypeRef p=NULL,s=NULL,parent=NULL;CGPoint pt;CGSize sz;
            AXUIElementCopyAttributeValue(el,kAXPositionAttribute,&p);
            AXUIElementCopyAttributeValue(el,kAXSizeAttribute,&s);
            if(p&&s&&CFGetTypeID(p)==AXValueGetTypeID()&&CFGetTypeID(s)==AXValueGetTypeID()&&
                AXValueGetValue((AXValueRef)p,kAXValueCGPointType,&pt)&&AXValueGetValue((AXValueRef)s,kAXValueCGSizeType,&sz)){
                items[count++]=bounds((CGRect){pt,sz});
            }
            if(p)CFRelease(p);if(s)CFRelease(s);
            AXUIElementCopyAttributeValue(el,kAXParentAttribute,&parent);
            CFRelease(el);el=(AXUIElementRef)parent;
        }
        if(el)CFRelease(el);
        return count;
    }
}
