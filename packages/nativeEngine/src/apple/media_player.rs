#![expect(
    unsafe_code,
    reason = "MediaPlayer has only an Objective-C interface; this module declares what the card needs of it and holds every call into it behind safe wrappers"
)]

use std::{cell::Cell, ffi::c_void, ptr::NonNull};

use block2::{DynBlock, RcBlock};
use objc2::{
    AnyThread,
    encode::{Encoding, RefEncode},
    extern_class, extern_methods, msg_send,
    rc::{Allocated, Retained, autoreleasepool},
    runtime::{AnyClass, AnyObject, NSObject},
};
use objc2_foundation::{NSData, NSDictionary, NSNumber, NSOperationQueue, NSSize, NSString};

#[cfg(target_os = "macos")]
const IMAGE: &std::ffi::CStr = c"NSImage";
#[cfg(target_os = "ios")]
const IMAGE: &std::ffi::CStr = c"UIImage";
const COVER_PIXELS: usize = 1024;

#[repr(C)]
struct CGImage {
    _private: [u8; 0],
}

unsafe impl RefEncode for CGImage {
    const ENCODING_REF: Encoding = Encoding::Pointer(&Encoding::Struct("CGImage", &[]));
}

#[link(name = "CoreFoundation", kind = "framework")]
unsafe extern "C" {
    fn CFRelease(object: NonNull<c_void>);
}

#[cfg(all(test, target_os = "macos"))]
#[link(name = "CoreGraphics", kind = "framework")]
unsafe extern "C" {
    fn CGImageGetWidth(image: NonNull<CGImage>) -> usize;
    fn CGImageGetHeight(image: NonNull<CGImage>) -> usize;
    fn CGImageGetBytesPerRow(image: NonNull<CGImage>) -> usize;
}

#[link(name = "ImageIO", kind = "framework")]
unsafe extern "C" {
    #[link_name = "kCGImageSourceCreateThumbnailFromImageAlways"]
    static FROM_THE_IMAGE: &'static NSString;
    #[link_name = "kCGImageSourceCreateThumbnailWithTransform"]
    static TURNED: &'static NSString;
    #[link_name = "kCGImageSourceShouldCacheImmediately"]
    static DECODED_NOW: &'static NSString;
    #[link_name = "kCGImageSourceThumbnailMaxPixelSize"]
    static LARGEST_SIDE: &'static NSString;
    fn CGImageSourceCreateWithData(
        data: NonNull<c_void>,
        options: *const c_void,
    ) -> Option<NonNull<c_void>>;
    fn CGImageSourceCreateThumbnailAtIndex(
        source: NonNull<c_void>,
        index: usize,
        options: NonNull<c_void>,
    ) -> Option<NonNull<CGImage>>;
}

#[link(name = "MediaPlayer", kind = "framework")]
unsafe extern "C" {
    #[link_name = "MPMediaItemPropertyTitle"]
    static TITLE: &'static NSString;
    #[link_name = "MPMediaItemPropertyArtist"]
    static ARTIST: &'static NSString;
    #[link_name = "MPMediaItemPropertyArtwork"]
    static ARTWORK: &'static NSString;
    #[link_name = "MPMediaItemPropertyPlaybackDuration"]
    static DURATION: &'static NSString;
    #[link_name = "MPNowPlayingInfoPropertyElapsedPlaybackTime"]
    static ELAPSED: &'static NSString;
    #[link_name = "MPNowPlayingInfoPropertyPlaybackRate"]
    static RATE: &'static NSString;
    #[link_name = "MPNowPlayingInfoPropertyDefaultPlaybackRate"]
    static DEFAULT_RATE: &'static NSString;
}

type Info = NSDictionary<NSString, AnyObject>;
type Draw = dyn Fn(NSSize) -> *mut AnyObject;
type Handler = dyn Fn(NonNull<NSObject>) -> isize;

extern_class!(
    #[unsafe(super(NSObject))]
    #[name = "MPNowPlayingInfoCenter"]
    struct InfoCenter;
);

impl InfoCenter {
    extern_methods!(
        #[unsafe(method(defaultCenter))]
        fn shared() -> Retained<Self>;

        #[unsafe(method(setNowPlayingInfo:))]
        unsafe fn set_info(&self, info: Option<&Info>);

        #[cfg(target_os = "macos")]
        #[unsafe(method(setPlaybackState:))]
        fn set_state(&self, state: usize);
    );
}

extern_class!(
    #[unsafe(super(NSObject))]
    #[name = "MPMediaItemArtwork"]
    struct Artwork;
);

impl Artwork {
    extern_methods!(
        #[unsafe(method(initWithBoundsSize:requestHandler:))]
        unsafe fn init(
            this: Allocated<Self>,
            size: NSSize,
            draw: &DynBlock<Draw>,
        ) -> Retained<Self>;
    );
}

extern_class!(
    #[unsafe(super(NSObject))]
    #[name = "MPChangePlaybackPositionCommandEvent"]
    struct PlaceEvent;
);

impl PlaceEvent {
    extern_methods!(
        #[unsafe(method(positionTime))]
        fn seconds(&self) -> f64;
    );
}

extern_class!(
    #[unsafe(super(NSObject))]
    #[name = "MPRemoteCommand"]
    struct RemoteCommand;
);

impl RemoteCommand {
    extern_methods!(
        #[unsafe(method(setEnabled:))]
        fn enable(&self, enabled: bool);

        #[unsafe(method(addTargetWithHandler:))]
        unsafe fn add(&self, handler: &DynBlock<Handler>) -> Retained<AnyObject>;

        #[unsafe(method(removeTarget:))]
        unsafe fn remove(&self, target: &AnyObject);
    );
}

extern_class!(
    #[unsafe(super(NSObject))]
    #[name = "MPRemoteCommandCenter"]
    struct CommandCenter;
);

impl CommandCenter {
    extern_methods!(
        #[unsafe(method(sharedCommandCenter))]
        fn shared() -> Retained<Self>;

        #[unsafe(method(playCommand))]
        fn play(&self) -> Retained<RemoteCommand>;

        #[unsafe(method(pauseCommand))]
        fn pause(&self) -> Retained<RemoteCommand>;

        #[unsafe(method(togglePlayPauseCommand))]
        fn toggle(&self) -> Retained<RemoteCommand>;

        #[unsafe(method(changePlaybackPositionCommand))]
        fn seek(&self) -> Retained<RemoteCommand>;

        #[unsafe(method(stopCommand))]
        fn stop(&self) -> Retained<RemoteCommand>;

        #[unsafe(method(nextTrackCommand))]
        fn next(&self) -> Retained<RemoteCommand>;

        #[unsafe(method(previousTrackCommand))]
        fn previous(&self) -> Retained<RemoteCommand>;

        #[unsafe(method(skipForwardCommand))]
        fn skip_forward(&self) -> Retained<RemoteCommand>;

        #[unsafe(method(skipBackwardCommand))]
        fn skip_backward(&self) -> Retained<RemoteCommand>;

        #[unsafe(method(seekForwardCommand))]
        fn wind_forward(&self) -> Retained<RemoteCommand>;

        #[unsafe(method(seekBackwardCommand))]
        fn wind_backward(&self) -> Retained<RemoteCommand>;

        #[unsafe(method(changePlaybackRateCommand))]
        fn change_rate(&self) -> Retained<RemoteCommand>;
    );
}

pub(super) struct Thumbnail(NonNull<CGImage>);

impl Thumbnail {
    pub(super) fn read(bytes: &[u8]) -> Option<Self> {
        let data = NSData::with_bytes(bytes);
        let source =
            unsafe { CGImageSourceCreateWithData(NonNull::from(&*data).cast(), std::ptr::null()) }?;
        let options: Retained<Info> = unsafe {
            let yes = NSNumber::new_bool(true);
            let largest = NSNumber::new_usize(COVER_PIXELS);
            NSDictionary::from_slices(
                &[FROM_THE_IMAGE, TURNED, DECODED_NOW, LARGEST_SIDE],
                &[&*yes as &AnyObject, &yes, &yes, &largest],
            )
        };
        let image = unsafe {
            let made =
                CGImageSourceCreateThumbnailAtIndex(source, 0, NonNull::from(&*options).cast());
            CFRelease(source);
            made
        };
        image.map(Self)
    }

    #[cfg(all(test, target_os = "macos"))]
    pub(super) fn pixels(&self) -> [usize; 2] {
        unsafe { [CGImageGetWidth(self.0), CGImageGetHeight(self.0)] }
    }

    #[cfg(all(test, target_os = "macos"))]
    pub(super) fn bytes(&self) -> usize {
        unsafe { CGImageGetBytesPerRow(self.0) * CGImageGetHeight(self.0) }
    }

    fn image(&self, class: &AnyClass) -> Option<Retained<AnyObject>> {
        #[cfg(target_os = "macos")]
        let made = unsafe {
            let empty: Allocated<AnyObject> = msg_send![class, alloc];
            msg_send![empty, initWithCGImage: self.0, size: NSSize::new(0.0, 0.0)]
        };
        #[cfg(target_os = "ios")]
        let made = unsafe { msg_send![class, imageWithCGImage: self.0] };
        made
    }
}

impl Drop for Thumbnail {
    fn drop(&mut self) {
        unsafe { CFRelease(self.0.cast()) };
    }
}

pub(super) struct Cover(Retained<Artwork>);

#[expect(
    unsafe_code,
    reason = "a picture of UIKit or AppKit and the artwork made of it change no more once made, so the card makes them off the main thread and hands them to it"
)]
unsafe impl Send for Cover {}

impl Cover {
    pub(super) fn read(bytes: &[u8]) -> Option<Self> {
        autoreleasepool(|_| {
            let class = AnyClass::get(IMAGE)?;
            let drawn = Thumbnail::read(bytes)?.image(class)?;
            let size: NSSize = unsafe { msg_send![&*drawn, size] };
            let draw = RcBlock::new(move |_: NSSize| Retained::autorelease_return(drawn.clone()));
            Some(Self(unsafe {
                Artwork::init(Artwork::alloc(), size, &draw)
            }))
        })
    }
}

pub(super) struct Shown<'card> {
    pub(super) title: Option<&'card str>,
    pub(super) artist: &'card str,
    pub(super) cover: Option<&'card Cover>,
    pub(super) duration: f64,
    pub(super) elapsed: f64,
    pub(super) rate: f64,
    #[cfg(target_os = "macos")]
    pub(super) playing: bool,
}

impl Shown<'_> {
    fn info(&self) -> Retained<Info> {
        let title = self.title.map(NSString::from_str);
        let artist = NSString::from_str(self.artist);
        let [duration, elapsed, rate, default_rate] =
            [self.duration, self.elapsed, self.rate, 1.0].map(NSNumber::new_f64);
        let mut keys = unsafe { vec![ARTIST, DURATION, ELAPSED, RATE, DEFAULT_RATE] };
        let mut values: Vec<&AnyObject> = vec![&artist, &duration, &elapsed, &rate, &default_rate];
        if let Some(found) = &title {
            keys.push(unsafe { TITLE });
            values.push(found);
        }
        if let Some(found) = self.cover {
            keys.push(unsafe { ARTWORK });
            values.push(&found.0);
        }
        NSDictionary::from_slices(&keys, &values)
    }
}

pub(super) fn show(shown: &Shown<'_>) {
    let center = InfoCenter::shared();
    unsafe { center.set_info(Some(&shown.info())) };
    #[cfg(target_os = "macos")]
    center.set_state(if shown.playing { 1 } else { 2 });
}

pub(super) fn clear() {
    let center = InfoCenter::shared();
    unsafe { center.set_info(None) };
    #[cfg(target_os = "macos")]
    center.set_state(3);
}

#[derive(Clone, Copy)]
pub(super) enum Order {
    Play,
    Pause,
    Toggle,
    Seek { seconds: f64 },
}

#[derive(Clone, Copy)]
#[repr(isize)]
pub(super) enum Answer {
    Done = 0,
    NoContent = 100,
    NothingPlaying = 110,
    Failed = 200,
}

pub(super) struct Orders(Vec<(Retained<RemoteCommand>, Retained<AnyObject>)>);

#[expect(
    unsafe_code,
    reason = "the card adds, uses and removes the commands only in `on_main`, on the main thread"
)]
unsafe impl Send for Orders {}

impl Orders {
    pub(super) fn follow(answer: impl Fn(Order) -> Answer + Clone + 'static) -> Self {
        let center = CommandCenter::shared();
        for unknown in [
            center.stop(),
            center.next(),
            center.previous(),
            center.skip_forward(),
            center.skip_backward(),
            center.wind_forward(),
            center.wind_backward(),
            center.change_rate(),
        ] {
            unknown.enable(false);
        }
        let seek = |event: NonNull<NSObject>| {
            let place = unsafe { event.as_ref() }.downcast_ref::<PlaceEvent>()?;
            Some(Order::Seek {
                seconds: place.seconds(),
            })
        };
        let follow = |command: Retained<RemoteCommand>,
                      read: fn(NonNull<NSObject>) -> Option<Order>| {
            let told = answer.clone();
            let handler =
                RcBlock::new(move |event| read(event).map_or(Answer::Failed, &told) as isize);
            let target = unsafe { command.add(&handler) };
            command.enable(true);
            (command, target)
        };
        Self(vec![
            follow(center.play(), |_| Some(Order::Play)),
            follow(center.pause(), |_| Some(Order::Pause)),
            follow(center.toggle(), |_| Some(Order::Toggle)),
            follow(center.seek(), seek),
        ])
    }
}

impl Drop for Orders {
    fn drop(&mut self) {
        for (command, target) in &self.0 {
            unsafe { command.remove(target) };
            command.enable(false);
        }
    }
}

pub(super) fn on_main(act: impl FnOnce() + Send + 'static) {
    let once = Cell::new(Some(act));
    let block = RcBlock::new(move || {
        if let Some(run) = once.take() {
            autoreleasepool(|_| run());
        }
    });
    autoreleasepool(|_| unsafe { NSOperationQueue::mainQueue().addOperationWithBlock(&block) });
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::{COVER_PIXELS, Cover, Thumbnail};

    #[link(name = "AppKit", kind = "framework")]
    unsafe extern "C" {}

    fn picture(width: u16, height: u16) -> Vec<u8> {
        let pixels = u32::from(width) * u32::from(height) * 3;
        let mut bytes = b"BM".to_vec();
        for value in [54 + pixels, 0, 54, 40, width.into(), height.into()] {
            bytes.extend_from_slice(&value.to_le_bytes());
        }
        for value in [1_u16, 24] {
            bytes.extend_from_slice(&value.to_le_bytes());
        }
        for value in [0, pixels, 2835, 2835, 0, 0] {
            bytes.extend_from_slice(&value.to_le_bytes());
        }
        bytes.resize(54 + usize::from(width) * usize::from(height) * 3, 128);
        bytes
    }

    #[test]
    fn keeps_a_large_picture_at_the_size_of_the_card() {
        let thumbnail = Thumbnail::read(&picture(4000, 3000)).expect("the picture is read");
        assert_eq!(thumbnail.pixels(), [COVER_PIXELS, 768]);
        assert!(thumbnail.bytes() <= COVER_PIXELS * 768 * 4);
    }

    #[test]
    fn makes_a_cover_of_a_picture_and_none_of_other_bytes() {
        assert!(Cover::read(&picture(400, 300)).is_some());
        assert!(Cover::read(b"no picture").is_none());
    }
}
