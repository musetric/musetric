#![expect(
    unsafe_code,
    reason = "the notification center has only an Objective-C interface; this module holds its calls behind a safe observer"
)]

use std::ptr::NonNull;

use block2::RcBlock;
use objc2::{
    rc::Retained,
    runtime::{NSObjectProtocol, ProtocolObject},
};
use objc2_foundation::{NSNotification, NSNotificationCenter, NSNotificationName};

use super::gate::Gated;

type Handler = Box<dyn Fn(&NSNotification) + Send + Sync>;

pub(super) struct Observer {
    token: Retained<ProtocolObject<dyn NSObjectProtocol>>,
    _handler: Gated<Handler>,
}

unsafe impl Send for Observer {}

impl Observer {
    pub(super) fn listen(
        name: Option<&NSNotificationName>,
        handler: impl Fn(&NSNotification) + Send + Sync + 'static,
    ) -> Self {
        let gated = Gated::new(Box::new(handler) as Handler);
        let context = gated.context();
        let notice = RcBlock::new(move |notice: NonNull<NSNotification>| {
            unsafe { Gated::<Handler>::enter(context, |notify| notify(notice.as_ref())) };
        });
        Self {
            token: unsafe {
                NSNotificationCenter::defaultCenter()
                    .addObserverForName_object_queue_usingBlock(name, None, None, &notice)
            },
            _handler: gated,
        }
    }
}

impl Drop for Observer {
    fn drop(&mut self) {
        unsafe { NSNotificationCenter::defaultCenter().removeObserver(self.token.as_ref()) };
    }
}
