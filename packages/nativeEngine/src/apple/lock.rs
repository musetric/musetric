use std::sync::Mutex;

pub(crate) fn allocated<T>(value: T) -> Mutex<T> {
    let mutex = Mutex::new(value);
    drop(mutex.lock());
    mutex
}
