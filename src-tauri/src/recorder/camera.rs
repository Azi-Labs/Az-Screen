//! Preview and live picture-in-picture share the same device. The renderer
//! receives only the most recent RGBA frame, never a file or a device path.
use super::{Result, Status, View};
use tauri::{ipc::Response, AppHandle, Manager};

const FRAME: usize = 640 * 360 * 4;
struct Device {
    name: String,
    uid: String,
}

#[derive(Default)]
pub struct Cameras {
    scene: u64,
    devices: Vec<Device>,
    streams: [Option<(usize, native::Camera)>; 2],
}
impl Cameras {
    pub(crate) fn release(&mut self, scene: u64) {
        if self.scene == scene {
            self.streams = [None, None]
        }
    }
    pub(super) fn check(&self, scene: u64, ids: &[usize]) -> Result<()> {
        if (scene == self.scene && self.streams.iter().flatten().count() != ids.len())
            || (!ids.is_empty()
                && (scene != self.scene
                    || ids.len() > 2
                    || ids
                        .iter()
                        .enumerate()
                        .any(|(i, v)| self.streams[i].as_ref().map(|pair| pair.0) != Some(*v))))
        {
            return Err("请等摄像头预览就绪后再录制".into());
        }
        Ok(())
    }
    fn select(&mut self, index: usize, device: Option<usize>) -> Result<()> {
        if index >= 2 {
            return Err("最多同时启用两个摄像头".into());
        }
        if let Some(id) = device {
            let dev = self.devices.get(id).ok_or("摄像头已变更，请重新选择")?;
            if self.streams[1 - index]
                .as_ref()
                .is_some_and(|pair| pair.0 == id)
            {
                return Err("请选择其他摄像头".into());
            }
            if self.streams[index]
                .as_ref()
                .is_some_and(|pair| pair.0 == id)
            {
                return Ok(());
            }
            self.streams[index] = None;
            let stream = native::Camera::open(&dev.uid)?;
            self.streams[index] = Some((id, stream));
        } else {
            self.streams[index] = None
        }
        Ok(())
    }
}
#[tauri::command]
pub async fn recording_devices(app: AppHandle, window: View, id: u64) -> Result<Vec<String>> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<Status>();
        if !crate::is_shot(window.label()) || state.recording.lock().unwrap().is_some() {
            return Err("expired".into());
        }
        state.check(&window, id)?;
        let list = native::devices()?;
        if list.is_empty() {
            return Err("未检测到摄像头，请连接设备并检查系统权限".into());
        }
        let names = list.iter().map(|d| d.name.clone()).collect();
        let mut set = state.cameras.lock().unwrap();
        state.check(&window, id)?;
        if set.scene == id && set.streams.iter().any(Option::is_some) {
            return Err("请先关闭摄像头再刷新".into());
        }
        *set = Cameras {
            scene: id,
            devices: list,
            ..Default::default()
        };
        Ok(names)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn recording_camera(
    app: AppHandle,
    window: View,
    id: u64,
    index: usize,
    device: Option<usize>,
) -> Result<()> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<Status>();
        if !crate::is_shot(window.label()) || state.recording.lock().unwrap().is_some() {
            return Err("expired".into());
        }
        let mut set = state.cameras.lock().unwrap();
        state.check(&window, id)?;
        if set.scene != id {
            return Err("expired".into());
        }
        set.select(index, device)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn recording_lens(
    window: View,
    state: tauri::State<'_, Status>,
    id: u64,
    index: usize,
) -> Result<Response> {
    let scene = if crate::is_shot(window.label()) {
        state.check(&window, id)?;
        id
    } else {
        let mut slot = state.recording.lock().unwrap();
        let run = super::stage::active(&mut slot, &window, id)?;
        run.stage.scene
    };
    let set = state.cameras.lock().unwrap();
    if set.scene != scene {
        return Err("expired".into());
    }
    let (_, stream) = set
        .streams
        .get(index)
        .and_then(Option::as_ref)
        .ok_or("expired")?;
    Ok(Response::new(stream.frame()?))
}

#[cfg(all(test, windows, feature = "smoke"))]
pub(super) fn synthetic(scene: u64) -> Result<Cameras> {
    let mut cmd = super::encode::encoder()?;
    cmd.args(["-re", "-f", "lavfi", "-i", "color=red:size=640x360:rate=24"]);
    Ok(Cameras {
        scene,
        devices: vec![],
        streams: [Some((0, native::Camera::start(cmd)?)), None],
    })
}

#[cfg(windows)]
mod native {
    use super::super::encode::encoder;
    use super::*;
    use std::{
        io::Read,
        process::{Child, Command, Stdio},
        sync::{Arc, Mutex},
        thread,
        time::{Duration, Instant},
    };

    fn parse_devices(log: &str) -> Vec<Device> {
        let mut list = vec![];
        let mut pending = None;
        for line in log.lines().filter(|l| l.contains("[dshow @")) {
            let Some((_, item)) = line.split_once("] ") else {
                continue;
            };
            let item = item.trim();
            if let Some(uid) = item
                .strip_prefix("Alternative name \"")
                .and_then(|s| s.strip_suffix('"'))
            {
                if let Some(name) = pending.take() {
                    if uid.starts_with("@device_") && !uid.contains(':') {
                        list.push(Device {
                            name,
                            uid: uid.to_owned(),
                        })
                    }
                }
            } else {
                pending = item
                    .strip_prefix('"')
                    .and_then(|s| s.strip_suffix(')'))
                    .and_then(|s| s.rsplit_once("\" ("))
                    .filter(|(_, types)| types.split(',').any(|t| t.trim() == "video"))
                    .map(|(name, _)| name.to_string());
            }
        }
        list
    }
    pub fn devices() -> Result<Vec<Device>> {
        // DirectShow returns its device catalogue on stderr with a nonzero exit.
        let mut child = encoder()?
            .args([
                "-loglevel",
                "info",
                "-list_devices",
                "true",
                "-f",
                "dshow",
                "-i",
                "dummy",
            ])
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| e.to_string())?;
        let stderr = child.stderr.take().unwrap();
        let read = thread::spawn(move || {
            let mut data = vec![];
            stderr
                .take(1024 * 1024)
                .read_to_end(&mut data)
                .map(|_| data)
        });
        let until = Instant::now() + Duration::from_secs(8);
        while child.try_wait().map_err(|e| e.to_string())?.is_none() {
            if Instant::now() >= until {
                let _ = child.kill();
                let _ = child.wait();
                return Err("查找摄像头超时，请检查设备后重试".into());
            }
            thread::sleep(Duration::from_millis(30));
        }
        let output = read
            .join()
            .map_err(|_| "读取摄像头列表失败")?
            .map_err(|e| e.to_string())?;
        Ok(parse_devices(&String::from_utf8_lossy(&output)))
    }

    struct Latest {
        bytes: Vec<u8>,
        at: Instant,
        stopped: bool,
    }
    pub struct Camera {
        child: Child,
        latest: Arc<Mutex<Latest>>,
    }
    impl Drop for Camera {
        fn drop(&mut self) {
            let _ = self.child.kill();
            let _ = self.child.wait();
        }
    }
    impl Camera {
        pub fn open(uid: &str) -> Result<Self> {
            let mut cmd = encoder()?;
            cmd.args([
                "-f",
                "dshow",
                "-rtbufsize",
                "16M",
                "-i",
                &format!("video={uid}"),
            ]);
            Self::start(cmd)
        }
        pub(super) fn start(mut cmd: Command) -> Result<Self> {
            let mut child = cmd
                .args([
                    "-map",
                    "0:v:0",
                    "-an",
                    "-vf",
                    "fps=24,scale=640:360:force_original_aspect_ratio=increase,crop=640:360",
                    "-pix_fmt",
                    "rgba",
                    "-f",
                    "rawvideo",
                    "pipe:1",
                ])
                .stdout(Stdio::piped())
                .spawn()
                .map_err(|e| e.to_string())?;
            let mut pipe = child.stdout.take().unwrap();
            let start = Instant::now();
            let latest = Arc::new(Mutex::new(Latest {
                bytes: vec![],
                at: start,
                stopped: false,
            }));
            let sink = latest.clone();
            thread::spawn(move || {
                let mut frame = vec![0; FRAME];
                while pipe.read_exact(&mut frame).is_ok() {
                    let mut dst = sink.lock().unwrap();
                    std::mem::swap(&mut dst.bytes, &mut frame);
                    dst.at = Instant::now();
                    drop(dst);
                    frame.resize(FRAME, 0);
                }
                sink.lock().unwrap().stopped = true;
            });
            let cam = Self { child, latest };
            while start.elapsed() < Duration::from_secs(7) {
                let value = cam.latest.lock().unwrap();
                if value.stopped {
                    break;
                }
                if !value.bytes.is_empty() {
                    drop(value);
                    return Ok(cam);
                }
                drop(value);
                thread::sleep(Duration::from_millis(30));
            }
            Err("无法打开摄像头，请检查系统权限及设备占用".into())
        }
        pub fn frame(&self) -> Result<Vec<u8>> {
            let latest = self.latest.lock().unwrap();
            if latest.stopped || latest.at.elapsed() > Duration::from_secs(3) {
                return Err("摄像头已断开".into());
            }
            Ok(latest.bytes.clone())
        }
    }

    #[test]
    fn device_catalogue() {
        let input = r#"[dshow @ 0xabc] "相同名称" (video)
[dshow @ 0xabc]   Alternative name "@device_pnp_a"
[dshow @ 0xabc] "相同名称" (video, audio)
[dshow @ 0xabc]   Alternative name "@device_sw_b"
[dshow @ 0xabc] "Audio" (audio)
[dshow @ 0xabc]   Alternative name "@device_foo"
[dshow @ 0xabc] "extra" (video)
[dshow @ 0xabc]   Alternative name "@device_device:audio=something""#;
        let list = parse_devices(input);
        assert_eq!(list.len(), 2);
        assert_eq!(list[1].name, "相同名称");
        assert_eq!(list[1].uid, "@device_sw_b");
    }
    #[test]
    #[ignore = "camera preview from generated pixels only"]
    fn generated_camera() {
        let mut cmd = encoder().unwrap();
        cmd.args(["-re", "-f", "lavfi", "-i", "color=red:size=320x240:rate=24"]);
        let c = Camera::start(cmd).unwrap();
        let pixels = c.frame().unwrap();
        assert_eq!(pixels.len(), FRAME);
        assert!(pixels[0] > 225 && pixels[1] < 5 && pixels[2] < 5 && pixels[3] == 255);
        let mut cams = Cameras {
            scene: 3,
            streams: [Some((0, c)), None],
            devices: vec![Device {
                name: "".into(),
                uid: "".into(),
            }],
        };
        assert!(cams.check(3, &[0]).is_ok());
        assert!(cams.check(7, &[0]).is_err());
        assert!(cams.select(1, Some(0)).is_err());
        cams.release(3);
        assert!(cams.check(3, &[0]).is_err());
    }
}
#[cfg(target_os = "macos")]
mod native {
    use super::*;
    use std::ffi::{c_char, c_void, CStr, CString};
    extern "C" {
        fn az_camera_devices(
            ctx: *mut c_void,
            cb: extern "C" fn(*mut c_void, *const c_char, *const c_char),
        ) -> bool;
        fn az_camera_open(uid: *const c_char) -> *mut c_void;
        fn az_camera_read(cam: *mut c_void, buf: *mut u8) -> bool;
        fn az_camera_close(cam: *mut c_void);
    }
    extern "C" fn add(ctx: *mut c_void, name: *const c_char, uid: *const c_char) {
        if name.is_null() || uid.is_null() {
            return;
        }
        unsafe {
            (*ctx.cast::<Vec<Device>>()).push(Device {
                name: CStr::from_ptr(name).to_string_lossy().into_owned(),
                uid: CStr::from_ptr(uid).to_string_lossy().into_owned(),
            })
        }
    }
    pub fn devices() -> Result<Vec<Device>> {
        let mut list = Vec::new();
        if !unsafe { az_camera_devices((&mut list as *mut Vec<Device>).cast(), add) } {
            return Err("请在系统设置的隐私与安全性中允许摄像头".into());
        }
        Ok(list)
    }
    pub struct Camera(usize);
    impl Drop for Camera {
        fn drop(&mut self) {
            unsafe { az_camera_close(self.0 as *mut c_void) }
        }
    }
    impl Camera {
        pub fn open(uid: &str) -> Result<Self> {
            let uid = CString::new(uid).map_err(|e| e.to_string())?;
            let ptr = unsafe { az_camera_open(uid.as_ptr()) };
            if ptr.is_null() {
                return Err("无法打开摄像头，请检查系统权限及设备占用".into());
            }
            Ok(Self(ptr as usize))
        }
        pub fn frame(&self) -> Result<Vec<u8>> {
            let mut pixels = vec![0; FRAME];
            if !unsafe { az_camera_read(self.0 as *mut c_void, pixels.as_mut_ptr()) } {
                return Err("摄像头已断开".into());
            }
            Ok(pixels)
        }
    }
}
