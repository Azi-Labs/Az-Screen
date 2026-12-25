#import <AppKit/AppKit.h>
#import <CFNetwork/CFNetwork.h>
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
void az_peek(void *handle, bool active) {
    main_sync(^{
        NSWindow *window=(__bridge NSWindow *)handle;
        window.alphaValue=active ? 0.0 : 1.0;
    });
}
void az_prepare_overlay(void *handle) {
    main_sync(^{
        NSWindow *window=(__bridge NSWindow *)handle;
        window.level=NSStatusWindowLevel+1;
        window.hidesOnDeactivate=NO;
        window.collectionBehavior=NSWindowCollectionBehaviorCanJoinAllSpaces |
            NSWindowCollectionBehaviorFullScreenAuxiliary | NSWindowCollectionBehaviorStationary;
    });
}
void az_show_overlay(void *handle, bool focus) {
    main_sync(^{
        NSWindow *window=(__bridge NSWindow *)handle;
        window.level=NSStatusWindowLevel+1;
        window.hidesOnDeactivate=NO;
        window.collectionBehavior=NSWindowCollectionBehaviorCanJoinAllSpaces |
            NSWindowCollectionBehaviorFullScreenAuxiliary | NSWindowCollectionBehaviorStationary;
        if (focus) {
            [NSApp activateIgnoringOtherApps:YES];
            [window makeKeyAndOrderFront:nil];
        } else {
            [window orderFrontRegardless];
        }
    });
}
void az_activate_main(void *handle) {
    main_sync(^{
        NSWindow *window=(__bridge NSWindow *)handle;
        [NSApp activateIgnoringOtherApps:YES];
        [window makeKeyAndOrderFront:nil];
    });
}
void az_restore_level(void *handle) {
    main_sync(^{
        NSWindow *window=(__bridge NSWindow *)handle;
        window.level=NSStatusWindowLevel+1;
    });
}
double az_display_scale(int32_t x, int32_t y) {
    __block double scale = 1.0;
    main_sync(^{
        CGFloat top=CGDisplayBounds(CGMainDisplayID()).size.height;
        NSPoint pt=NSMakePoint((CGFloat)x+0.5, top-(CGFloat)y-0.5);
        for (NSScreen *screen in NSScreen.screens) {
            if (NSPointInRect(pt, screen.frame)) {
                scale=MAX(1.0, screen.backingScaleFactor);
                return;
            }
        }
        if (NSScreen.mainScreen) scale=MAX(1.0, NSScreen.mainScreen.backingScaleFactor);
    });
    return scale;
}
bool az_clipboard_write_text(const char *utf8) {
    @autoreleasepool {
        if (!utf8) return false;
        NSString *str=[NSString stringWithUTF8String:utf8];
        if (!str) return false;
        __block BOOL ok=NO;
        main_sync(^{
            NSPasteboard *pb=[NSPasteboard generalPasteboard];
            [pb clearContents];
            ok=[pb setString:str forType:NSPasteboardTypeString];
        });
        return ok;
    }
}
size_t az_system_proxy(char *buf, size_t cap) {
    @autoreleasepool {
        if (!buf || cap < 8) return 0;
        NSDictionary *settings=CFBridgingRelease(CFNetworkCopySystemProxySettings());
        if (!settings) return 0;
        NSString *result=nil;
        if ([settings[(__bridge NSString *)kCFNetworkProxiesHTTPSEnable] boolValue]) {
            NSString *host=settings[(__bridge NSString *)kCFNetworkProxiesHTTPSProxy];
            NSNumber *port=settings[(__bridge NSString *)kCFNetworkProxiesHTTPSPort];
            if (host.length && port.intValue > 0)
                result=[NSString stringWithFormat:@"http://%@:%d", host, port.intValue];
        }
        if (!result && [settings[(__bridge NSString *)kCFNetworkProxiesHTTPEnable] boolValue]) {
            NSString *host=settings[(__bridge NSString *)kCFNetworkProxiesHTTPProxy];
            NSNumber *port=settings[(__bridge NSString *)kCFNetworkProxiesHTTPPort];
            if (host.length && port.intValue > 0)
                result=[NSString stringWithFormat:@"http://%@:%d", host, port.intValue];
        }
        if (!result && [settings[(__bridge NSString *)kCFNetworkProxiesSOCKSEnable] boolValue]) {
            NSString *host=settings[(__bridge NSString *)kCFNetworkProxiesSOCKSProxy];
            NSNumber *port=settings[(__bridge NSString *)kCFNetworkProxiesSOCKSPort];
            if (host.length && port.intValue > 0)
                result=[NSString stringWithFormat:@"socks5h://%@:%d", host, port.intValue];
        }
        if (!result.length) return 0;
        const char *cstr=result.UTF8String;
        if (!cstr) return 0;
        size_t len=strlen(cstr);
        if (len >= cap) return 0;
        memcpy(buf, cstr, len+1);
        return len;
    }
}
bool az_clipboard_write_image(const uint8_t *png, size_t len, size_t width, size_t height, double scale) {
    @autoreleasepool {
        if (!png || !len) return false;
        NSData *pngData=[NSData dataWithBytes:png length:len];
        NSBitmapImageRep *rep=[NSBitmapImageRep imageRepWithData:pngData];
        double k=scale>=1.0 ? scale : 1.0;
        if (rep && width>0 && height>0) {
            rep.size=NSMakeSize((CGFloat)width/k, (CGFloat)height/k);
        }
        NSData *tiffData=rep ? [rep TIFFRepresentation] : nil;
        __block BOOL ok=NO;
        main_sync(^{
            NSPasteboard *pb=[NSPasteboard generalPasteboard];
            [pb clearContents];
            NSMutableArray<NSPasteboardType> *types=[NSMutableArray arrayWithObject:NSPasteboardTypePNG];
            if (tiffData) [types addObject:NSPasteboardTypeTIFF];
            [pb declareTypes:types owner:nil];
            ok=[pb setData:pngData forType:NSPasteboardTypePNG];
            if (tiffData) [pb setData:tiffData forType:NSPasteboardTypeTIFF];
        });
        return ok;
    }
}
bool az_clipboard_read_image(void *ctx, void (*emit)(void *, const uint8_t *, size_t)) {
    @autoreleasepool {
        __block NSData *data=nil;
        main_sync(^{
            NSPasteboard *pb=[NSPasteboard generalPasteboard];
            data=[pb dataForType:NSPasteboardTypePNG];
            if (!data.length) data=[pb dataForType:NSPasteboardTypeTIFF];
            if (!data.length) {
                NSArray *urls=[pb readObjectsForClasses:@[[NSURL class]]
                    options:@{NSPasteboardURLReadingFileURLsOnlyKey:@YES}];
                NSSet *exts=[NSSet setWithObjects:@"png",@"jpg",@"jpeg",@"webp",@"gif",@"bmp",@"tif",@"tiff",nil];
                for (NSURL *url in urls) {
                    if (!url.isFileURL) continue;
                    NSString *ext=url.pathExtension.lowercaseString;
                    if (![exts containsObject:ext]) continue;
                    NSDictionary *attrs=[NSFileManager.defaultManager attributesOfItemAtPath:url.path error:nil];
                    if ([attrs fileSize]==0 || [attrs fileSize]>64ULL*1024*1024) continue;
                    data=[NSData dataWithContentsOfURL:url];
                    if (data.length) break;
                }
            }
        });
        if (!data.length) return false;
        emit(ctx, (const uint8_t *)data.bytes, (size_t)data.length);
        return true;
    }
}
Bounds az_position(void *handle, Bounds input, bool set) {
    __block Bounds result;
    main_sync(^{
        NSWindow *window=(__bridge NSWindow *)handle;
        CGFloat top=CGDisplayBounds(CGMainDisplayID()).size.height;
        if (set) {
            window.level=NSStatusWindowLevel+1;
            window.hidesOnDeactivate=NO;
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
                (void)error; content=c; dispatch_semaphore_signal(ready);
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
                (void)error;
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
        request.automaticallyDetectsLanguage=YES;
        request.recognitionLanguages=@[@"zh-Hans",@"zh-Hant",@"en-US",@"ja-JP",@"ko-KR"];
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
        CGRect rootRect=CGRectMake(root.x,root.y,root.w,root.h);
        CGPoint ptHit=CGPointMake(x,y);
        for(NSDictionary *window in windows){
            if([window[(__bridge NSString*)kCGWindowLayer] intValue]!=0) continue;
            pid_t owner=[window[(__bridge NSString*)kCGWindowOwnerPID] intValue];
            if(owner<=0 || owner==getpid()) continue;
            CGRect r;
            if (!CGRectMakeWithDictionaryRepresentation((__bridge CFDictionaryRef)window[(__bridge NSString*)kCGWindowBounds],&r)) continue;
            if(!CGRectContainsPoint(r,ptHit) || !CGRectIntersectsRect(r,rootRect)) continue;
            pid=owner;
            break;
        }
        if(pid<=0)return 0;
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

#import <CoreMedia/CoreMedia.h>
#import <AVFoundation/AVFoundation.h>
#import <AudioToolbox/AudioToolbox.h>
#import <CoreVideo/CoreVideo.h>

// Only the last complete frame is retained. Callbacks never hold Rust references.
@interface AZScroll : NSObject <SCStreamOutput, SCStreamDelegate>
@property(nonatomic,strong) SCStream *stream;
@property(nonatomic,strong) id latest;
@property(nonatomic,strong) NSMutableData *sound;
@property(nonatomic,strong) dispatch_semaphore_t ready;
@property(nonatomic) Bounds area;
@property(nonatomic) pid_t pid;
@property(nonatomic) CGWindowID windowID;
@property(nonatomic) CGRect initial;
@property(atomic) BOOL stopped;
@end
@implementation AZScroll
- (void)stream:(SCStream *)stream didOutputSampleBuffer:(CMSampleBufferRef)sample
        ofType:(SCStreamOutputType)type {
    if (self.stopped || !CMSampleBufferIsValid(sample)) return;
    if (type==SCStreamOutputTypeAudio && self.sound) {
        const AudioStreamBasicDescription *fmt=CMAudioFormatDescriptionGetStreamBasicDescription(CMSampleBufferGetFormatDescription(sample));
        if (!fmt || fmt->mBitsPerChannel!=32 || !(fmt->mFormatFlags & kAudioFormatFlagIsFloat)) {
            self.stopped=YES;return;
        }
        struct {AudioBufferList list;AudioBuffer extra;} buffers;
        CMBlockBufferRef block=NULL;
        OSStatus status=CMSampleBufferGetAudioBufferListWithRetainedBlockBuffer(sample,NULL,&buffers.list,sizeof(buffers),NULL,NULL,0,&block);
        if (status==noErr && buffers.list.mNumberBuffers>0) {
            AudioBuffer *ch=buffers.list.mBuffers;
            size_t n=CMSampleBufferGetNumSamples(sample);
            NSMutableData *pcm=[NSMutableData dataWithLength:n*4];
            int16_t *dst=pcm.mutableBytes;
            for (size_t i=0;i<n;i++) for (size_t c=0;c<2;c++) {
                AudioBuffer b=ch[MIN(c,buffers.list.mNumberBuffers-1)];
                if (!b.mData || !b.mNumberChannels) continue;
                size_t p=i*b.mNumberChannels+MIN(c,b.mNumberChannels-1);
                if ((p+1)*sizeof(float)<=b.mDataByteSize) {
                    float value=((float*)b.mData)[p];
                    dst[i*2+c]=(int16_t)(MAX(-1.f,MIN(1.f,value))*32767.f);
                }
            }
            @synchronized(self.sound){
                const NSUInteger cap=48000*4*2;
                [self.sound appendData:pcm];
                if(self.sound.length>cap){
                    [self.sound replaceBytesInRange:NSMakeRange(0, self.sound.length-cap) withBytes:NULL length:0];
                }
            }
        }
        if(block)CFRelease(block);
        return;
    }
    if(type!=SCStreamOutputTypeScreen)return;
    NSArray *attachments = (__bridge NSArray *)CMSampleBufferGetSampleAttachmentsArray(sample,NO);
    NSDictionary *info = attachments.firstObject;
    if (!info || [info[SCStreamFrameInfoStatus] integerValue] != SCFrameStatusComplete) return;
    CVPixelBufferRef image = CMSampleBufferGetImageBuffer(sample);
    if (!image) return;
    @synchronized(self) {
        if (!self.latest) dispatch_semaphore_signal(self.ready);
        self.latest = (__bridge id)image;
    }
}
- (void)stream:(SCStream *)stream didStopWithError:(NSError *)error {
    self.stopped = YES;
    dispatch_semaphore_signal(self.ready);
}
@end

static CGWindowID target_at(CGPoint p, pid_t *pid, CGRect *windowRect) {
    NSArray *windows = CFBridgingRelease(CGWindowListCopyWindowInfo(
        kCGWindowListOptionOnScreenOnly|kCGWindowListExcludeDesktopElements,kCGNullWindowID));
    for (NSDictionary *item in windows) {
        if ([item[(__bridge NSString *)kCGWindowLayer] intValue] != 0) continue;
        CGRect rect;
        if (CGRectMakeWithDictionaryRepresentation((__bridge CFDictionaryRef)item[(__bridge NSString *)kCGWindowBounds],&rect)
            && CGRectContainsPoint(rect,p)) {
            if (windowRect) *windowRect=rect;
            *pid = [item[(__bridge NSString *)kCGWindowOwnerPID] intValue];
            return [item[(__bridge NSString *)kCGWindowNumber] unsignedIntValue];
        }
    }
    return 0;
}
static CGPoint midpoint(Bounds r) { return CGPointMake(r.x+r.w*.5,r.y+r.h*.5); }
static void stop_scroll(AZScroll *obj) {
    obj.stopped = YES;
    SCStream *stream = obj.stream;
    obj.stream = nil;
    [stream stopCaptureWithCompletionHandler:^(NSError *error){(void)error;}];
}
// SCStream normally omits all Az-Screen windows. During a recording,
// include exactly the transparent drawing and camera surface.
#include <stdatomic.h>
static _Atomic(CGWindowID) stageWindow = 0;
void az_stage_window(void *handle){
    main_sync(^{
        NSWindow *stage=(__bridge NSWindow *)handle;
        stage.level=NSStatusWindowLevel;
        atomic_store(&stageWindow,stage ? (CGWindowID)stage.windowNumber : 0);
    });
}
void *az_stream_start(Bounds area, uint32_t fps, bool cursor, bool systemAudio) {
    @autoreleasepool {
        AZScroll *obj = [AZScroll new];
        obj.area = area;
        pid_t pid = 0;
        CGRect initial=CGRectZero;
        obj.windowID = target_at(midpoint(area),&pid,&initial);
        obj.initial=initial;
        if (!fps && (!obj.windowID || pid<=0 || pid==getpid())) return NULL;
        obj.pid = pid;
        obj.ready = dispatch_semaphore_create(0);
        dispatch_semaphore_t loaded = dispatch_semaphore_create(0);
        dispatch_time_t deadline = dispatch_time(DISPATCH_TIME_NOW,4*NSEC_PER_SEC);
        __block SCShareableContent *content = nil;
        [SCShareableContent getShareableContentExcludingDesktopWindows:NO onScreenWindowsOnly:YES
            completionHandler:^(SCShareableContent *c,NSError *error) {
                (void)error; content=c; dispatch_semaphore_signal(loaded);
            }];
        if (dispatch_semaphore_wait(loaded,deadline)) return NULL;
        CGRect region = CGRectMake(area.x,area.y,area.w,area.h);
        for (SCDisplay *display in content.displays) {
            if (!CGRectContainsRect(display.frame,region)) continue;
            NSMutableArray *own = [NSMutableArray array];
            CGWindowID stage=fps ? atomic_load(&stageWindow) : 0;
            for (SCWindow *window in content.windows)
                if (window.owningApplication.processID==getpid() && window.windowID!=stage)
                    [own addObject:window];
            SCContentFilter *filter = [[SCContentFilter alloc] initWithDisplay:display excludingWindows:own];
            SCStreamConfiguration *cfg = [SCStreamConfiguration new];
            cfg.sourceRect = CGRectOffset(region,-display.frame.origin.x,-display.frame.origin.y);
            CGFloat k = MAX(1,filter.pointPixelScale);
            cfg.width = (size_t)round(k*area.w);
            cfg.height = (size_t)round(k*area.h);
            if (cfg.width*cfg.height>16777216) return NULL;
            cfg.minimumFrameInterval = CMTimeMake(1,fps?(int32_t)fps:20);
            cfg.queueDepth = 3;
            cfg.pixelFormat = kCVPixelFormatType_32BGRA;
            cfg.showsCursor = cursor;
            if(systemAudio){cfg.capturesAudio=YES;cfg.sampleRate=48000;cfg.channelCount=2;cfg.excludesCurrentProcessAudio=YES;obj.sound=[NSMutableData data];}
            obj.stream = [[SCStream alloc] initWithFilter:filter configuration:cfg delegate:obj];
            dispatch_queue_t queue = dispatch_queue_create("com.azi36.azscreen.scroll",DISPATCH_QUEUE_SERIAL);
            NSError *error = nil;
            if (![obj.stream addStreamOutput:obj type:SCStreamOutputTypeScreen sampleHandlerQueue:queue error:&error]) {
                stop_scroll(obj);return NULL;
            }
            if(systemAudio && ![obj.stream addStreamOutput:obj type:SCStreamOutputTypeAudio sampleHandlerQueue:queue error:&error]){
                stop_scroll(obj);return NULL;
            }
            [obj.stream startCaptureWithCompletionHandler:^(NSError *e){
                if (e) {obj.stopped=YES;dispatch_semaphore_signal(obj.ready);}
            }];
            if (dispatch_semaphore_wait(obj.ready,deadline) || obj.stopped) {
                stop_scroll(obj);return NULL;
            }
            return (__bridge_retained void *)obj;
        }
        return NULL;
    }
}
bool az_scroll_check(void *handle) {
    @autoreleasepool {
        AZScroll *obj=(__bridge AZScroll *)handle;
        pid_t pid=0;
        CGRect current=CGRectZero;
        return !obj.stopped && target_at(midpoint(obj.area),&pid,&current)==obj.windowID &&
               pid==obj.pid && CGRectEqualToRect(obj.initial,current);
    }
}
bool az_scroll_read(void *handle,void *ctx,EmitFrame emit) {
    @autoreleasepool {
        AZScroll *obj=(__bridge AZScroll *)handle;
        CVPixelBufferRef image=NULL;
        @synchronized(obj) {
            if (obj.stopped||!obj.latest) return false;
            image=CVPixelBufferRetain((__bridge CVPixelBufferRef)obj.latest);
        }
        if (CVPixelBufferLockBaseAddress(image,kCVPixelBufferLock_ReadOnly)!=kCVReturnSuccess){
            CVPixelBufferRelease(image);return false;
        }
        size_t w=CVPixelBufferGetWidth(image),h=CVPixelBufferGetHeight(image);
        const uint8_t *base=CVPixelBufferGetBaseAddress(image);
        size_t stride=CVPixelBufferGetBytesPerRow(image);
        uint8_t *rgba=base && w*h<=16777216 ? malloc(w*h*4) : NULL;
        if (rgba) {
            for (size_t y=0;y<h;y++) for (size_t x=0;x<w;x++) {
                const uint8_t *p=base+y*stride+x*4;
                uint8_t *d=rgba+(y*w+x)*4;
                d[0]=p[2];d[1]=p[1];d[2]=p[0];d[3]=255;
            }
        }
        CVPixelBufferUnlockBaseAddress(image,kCVPixelBufferLock_ReadOnly);
        CVPixelBufferRelease(image);
        bool ok=rgba && emit(ctx,obj.area,w,h,rgba);
        free(rgba);return ok;
    }
}
bool az_scroll_wheel(void *handle,int32_t x,int32_t y,bool horizontal) {
    @autoreleasepool {
        AZScroll *obj=(__bridge AZScroll *)handle;
        pid_t pid=0, front=(pid_t)az_foreground();
        CGPoint point=CGPointMake(x,y);
        if (!AXIsProcessTrusted() || obj.stopped || (front!=obj.pid && front!=getpid()) ||
            target_at(point,&pid,NULL)!=obj.windowID || pid!=obj.pid) return false;
        int32_t step=MIN(160,MAX(12,(horizontal?obj.area.w:obj.area.h)/4));
        CGEventRef e=CGEventCreateScrollWheelEvent(NULL,kCGScrollEventUnitPixel,2,horizontal?0:-step,horizontal?-step:0);
        if (!e) return false;
        CGEventSetLocation(e,point);
        CGEventPostToPid(obj.pid,e);
        CFRelease(e);
        return true;
    }
}
void az_scroll_stop(void *handle) {
    @autoreleasepool { AZScroll *obj=CFBridgingRelease(handle);stop_scroll(obj); }
}

static bool media_access(AVMediaType type) {
    @autoreleasepool {
        AVAuthorizationStatus status=[AVCaptureDevice authorizationStatusForMediaType:type];
        if(status!=AVAuthorizationStatusNotDetermined)return status==AVAuthorizationStatusAuthorized;
        dispatch_semaphore_t ready=dispatch_semaphore_create(0);
        __block BOOL ok=NO;
        [AVCaptureDevice requestAccessForMediaType:type completionHandler:^(BOOL granted){
            ok=granted;dispatch_semaphore_signal(ready);
        }];
        return !dispatch_semaphore_wait(ready,dispatch_time(DISPATCH_TIME_NOW,60*NSEC_PER_SEC)) && ok;
    }
}
bool az_microphone_access(void) {return media_access(AVMediaTypeAudio);}
size_t az_stream_audio(void *handle,int16_t *out,size_t capacity){
    @autoreleasepool{
        AZScroll *obj=(__bridge AZScroll *)handle;
        @synchronized(obj.sound){
            size_t n=MIN(obj.sound.length/2,capacity);
            if(n)memcpy(out,obj.sound.bytes,n*2);
            [obj.sound setLength:0];
            return n;
        }
    }
}
bool az_stream_video(void *handle,void *ctx,bool (*emit)(void*,size_t,size_t,size_t,const uint8_t*)){
    @autoreleasepool{
        AZScroll *obj=(__bridge AZScroll *)handle;
        CVPixelBufferRef frame=NULL;
        @synchronized(obj){
            if(obj.stopped||!obj.latest)return false;
            frame=CVPixelBufferRetain((__bridge CVPixelBufferRef)obj.latest);
        }
        bool ok=false;
        if(CVPixelBufferLockBaseAddress(frame,kCVPixelBufferLock_ReadOnly)==kCVReturnSuccess){
            ok=emit(ctx,CVPixelBufferGetWidth(frame),CVPixelBufferGetHeight(frame),
                    CVPixelBufferGetBytesPerRow(frame),CVPixelBufferGetBaseAddress(frame));
            CVPixelBufferUnlockBaseAddress(frame,kCVPixelBufferLock_ReadOnly);
        }
        CVPixelBufferRelease(frame);return ok;
    }
}

@interface AZRecordOutline : NSView
@end
@implementation AZRecordOutline
- (void)drawRect:(NSRect)dirty {
    [[NSColor colorWithSRGBRed:.92 green:.27 blue:.34 alpha:.9] setFill];
    NSFrameRectWithWidth(self.bounds,2);
}
@end
void az_record_outline(Bounds r,bool active){
    main_sync(^{
        static NSPanel *outline=nil;
        [outline orderOut:nil];
        outline=nil;
        if(!active)return;
        CGFloat top=CGDisplayBounds(CGMainDisplayID()).size.height;
        NSRect rect=NSMakeRect(r.x-2,top-r.y-r.h-2,r.w+4,r.h+4);
        outline=[[NSPanel alloc] initWithContentRect:rect styleMask:NSWindowStyleMaskBorderless|NSWindowStyleMaskNonactivatingPanel backing:NSBackingStoreBuffered defer:NO];
        outline.level=NSStatusWindowLevel;
        outline.collectionBehavior=NSWindowCollectionBehaviorCanJoinAllSpaces|NSWindowCollectionBehaviorFullScreenAuxiliary|NSWindowCollectionBehaviorStationary;
        outline.ignoresMouseEvents=YES;
        outline.hidesOnDeactivate=NO;
        outline.opaque=NO;
        outline.hasShadow=NO;
        outline.backgroundColor=NSColor.clearColor;
        outline.contentView=[[AZRecordOutline alloc] initWithFrame:NSMakeRect(0,0,rect.size.width,rect.size.height)];
        [outline orderFrontRegardless];
    });
}

#import <CoreImage/CoreImage.h>

// Explicit video-only AVFoundation sessions. Microphone permission and
// audio capture are independent of the camera selection.
bool az_camera_devices(void *ctx, void (*emit)(void *, const char *, const char *)){
    @autoreleasepool {
        if (!media_access(AVMediaTypeVideo)) return false;
        AVCaptureDeviceDiscoverySession *list=[AVCaptureDeviceDiscoverySession
            discoverySessionWithDeviceTypes:@[AVCaptureDeviceTypeBuiltInWideAngleCamera,
                AVCaptureDeviceTypeExternal, AVCaptureDeviceTypeContinuityCamera]
            mediaType:AVMediaTypeVideo position:AVCaptureDevicePositionUnspecified];
        for (AVCaptureDevice *dev in list.devices)
            emit(ctx,dev.localizedName.UTF8String,dev.uniqueID.UTF8String);
        return true;
    }
}
@interface AZCamera : NSObject <AVCaptureVideoDataOutputSampleBufferDelegate>
@property(nonatomic,strong) AVCaptureSession *session;
@property(nonatomic,strong) CIContext *context;
@property(nonatomic,strong) dispatch_semaphore_t first;
@property(nonatomic,strong) NSMutableData *pixels;
@property(nonatomic) NSTimeInterval timestamp;
@end
@implementation AZCamera
- (void)captureOutput:(AVCaptureOutput *)output didOutputSampleBuffer:(CMSampleBufferRef)sample
       fromConnection:(AVCaptureConnection *)connection {
    @autoreleasepool {
        CVPixelBufferRef image=CMSampleBufferGetImageBuffer(sample);
        if (!image) return;
        CIImage *frame=[CIImage imageWithCVPixelBuffer:image];
        CGFloat w=frame.extent.size.width, h=frame.extent.size.height;
        if (w<1 || h<1) return;
        CGFloat k=MAX(640.0/w,360.0/h);
        frame=[frame imageByApplyingTransform:CGAffineTransformMakeScale(k,k)];
        CGRect crop=CGRectMake((w*k-640)/2,(h*k-360)/2,640,360);
        CGColorSpaceRef space=CGColorSpaceCreateDeviceRGB();
        @synchronized(self) {
            [self.context render:frame toBitmap:self.pixels.mutableBytes rowBytes:640*4
                     bounds:crop format:kCIFormatRGBA8 colorSpace:space];
            if (!self.timestamp) dispatch_semaphore_signal(self.first);
            self.timestamp=NSProcessInfo.processInfo.systemUptime;
        }
        CGColorSpaceRelease(space);
    }
}
@end
void *az_camera_open(const char *uid) {
    @autoreleasepool {
        AVCaptureDevice *dev=[AVCaptureDevice deviceWithUniqueID:[NSString stringWithUTF8String:uid]];
        if (!dev || ![dev hasMediaType:AVMediaTypeVideo]) return NULL;
        AVCaptureDeviceInput *input=[AVCaptureDeviceInput deviceInputWithDevice:dev error:nil];
        AZCamera *obj=[AZCamera new];
        obj.session=[AVCaptureSession new];
        obj.pixels=[NSMutableData dataWithLength:640*360*4];
        obj.first=dispatch_semaphore_create(0);
        obj.context=[CIContext contextWithOptions:nil];
        if (!input || ![obj.session canAddInput:input]) return NULL;
        [obj.session addInput:input];
        if ([obj.session canSetSessionPreset:AVCaptureSessionPreset1280x720])
            obj.session.sessionPreset=AVCaptureSessionPreset1280x720;
        AVCaptureVideoDataOutput *out=[AVCaptureVideoDataOutput new];
        out.alwaysDiscardsLateVideoFrames=YES;
        [out setSampleBufferDelegate:obj queue:dispatch_queue_create("com.azi36.azscreen.camera", DISPATCH_QUEUE_SERIAL)];
        if (![obj.session canAddOutput:out]) return NULL;
        [obj.session addOutput:out];
        [obj.session startRunning];
        if (dispatch_semaphore_wait(obj.first,dispatch_time(DISPATCH_TIME_NOW,7*NSEC_PER_SEC))) {
            [obj.session stopRunning];
            return NULL;
        }
        return (__bridge_retained void *)obj;
    }
}
bool az_camera_read(void *handle,uint8_t *buf){
    @autoreleasepool {
        AZCamera *obj=(__bridge AZCamera *)handle;
        @synchronized(obj){
            if (NSProcessInfo.processInfo.systemUptime-obj.timestamp>3) return false;
            memcpy(buf,obj.pixels.bytes,640*360*4);
            return true;
        }
    }
}
void az_camera_close(void *handle) {
    @autoreleasepool {
        AZCamera *obj=CFBridgingRelease(handle);
        [obj.session stopRunning];
    }
}

#include <sys/mount.h>
uint64_t az_free_space(const char *path) {
    struct statfs disk;
    if (statfs(path, &disk) != 0) return UINT64_MAX;
    return (uint64_t)disk.f_bavail * disk.f_bsize;
}
