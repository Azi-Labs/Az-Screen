//! Each enabled source has its own PCM clock and gain. Device callbacks only
//! enqueue bounded packets. Disk I/O stays on the recording thread.
use super::{encode::CHANNELS, Board, Result};
use cpal::{
    traits::{DeviceTrait, HostTrait, StreamTrait},
    SampleFormat, Stream,
};
use std::{
    fs::{File, OpenOptions},
    io::{Seek, SeekFrom, Write},
    path::Path,
    sync::{
        atomic::{AtomicBool, Ordering::SeqCst},
        mpsc::{sync_channel, Receiver, SyncSender},
        Arc,
    },
};
const RATE: u64 = 48_000;
struct Packet {
    at: u64,
    rate: u32,
    channels: usize,
    data: Vec<i16>,
}
pub struct Audio {
    _stream: Option<Stream>,
    file: File,
    position: u64,
    packets: Receiver<Packet>,
    failed: Arc<AtomicBool>,
}
fn open(
    system: bool,
    tx: SyncSender<Packet>,
    failed: Arc<AtomicBool>,
    board: Arc<Board>,
) -> Result<Stream> {
    let host = cpal::default_host();
    let device = if system {
        host.default_output_device()
    } else {
        host.default_input_device()
    }
    .ok_or(if system {
        "未检测到系统音频设备"
    } else {
        "未检测到麦克风"
    })?;
    let config = if system {
        device.default_output_config()
    } else {
        device.default_input_config()
    }
    .map_err(|_| "无法读取音频设备设置")?;
    let rate = config.sample_rate();
    let channels = config.channels() as usize;
    if rate == 0 || channels == 0 {
        return Err("音频设备参数无效".into());
    }
    let flag = failed.clone();
    let error = move |_: cpal::StreamError| flag.store(true, SeqCst);
    macro_rules! input {
        ($ty:ty) => {
            device.build_input_stream(
                &config.config(),
                move |src: &[$ty], _: &cpal::InputCallbackInfo| {
                    if let Some((at, frames)) = board.audio_window(rate) {
                        // A hardware buffer delivered on resume may straddle the pause.
                        let from = src.len().saturating_sub(frames.saturating_mul(channels));
                        let data = src[from..]
                            .iter()
                            .copied()
                            .map(cpal::Sample::to_sample::<i16>)
                            .collect();
                        if tx
                            .try_send(Packet {
                                at,
                                rate,
                                channels,
                                data,
                            })
                            .is_err()
                        {
                            failed.store(true, SeqCst);
                        }
                    }
                },
                error,
                None,
            )
        };
    }
    let stream = match config.sample_format() {
        SampleFormat::F32 => input!(f32),
        SampleFormat::I16 => input!(i16),
        SampleFormat::U16 => input!(u16),
        SampleFormat::I32 => input!(i32),
        SampleFormat::F64 => input!(f64),
        _ => return Err("当前音频设备格式不受支持，请切换默认设备".into()),
    }
    .map_err(|_| {
        if system {
            "无法录制系统声音，请检查默认播放设备"
        } else {
            "无法打开麦克风，请检查设备和麦克风权限"
        }
    })?;
    stream.play().map_err(|_| "无法开启音频设备")?;
    Ok(stream)
}
impl Audio {
    pub fn new(dir: &Path, index: usize, board: Arc<Board>) -> Result<Self> {
        let mut file = File::create(dir.join(CHANNELS[index])).map_err(|e| e.to_string())?;
        file.write_all(&[0; 44]).map_err(|e| e.to_string())?;
        let (tx, packets) = sync_channel(128);
        let failed = Arc::new(AtomicBool::new(false));
        let stream = if cfg!(target_os = "macos") && index == 0 {
            None
        } else {
            Some(open(index == 0, tx, failed.clone(), board)?)
        };
        Ok(Self {
            _stream: stream,
            file,
            position: 0,
            packets,
            failed,
        })
    }
    pub fn drain(&mut self) -> Result<()> {
        if self.failed.load(SeqCst) {
            return Err("音频设备中断或数据积压，已停止并保留此前的录制".into());
        }
        while let Ok(packet) = self.packets.try_recv() {
            self.write(packet).map_err(|e| e.to_string())?;
        }
        Ok(())
    }
    #[cfg(target_os = "macos")]
    pub fn system(&mut self, data: Vec<i16>, at: u64) -> Result<()> {
        self.write(Packet {
            at,
            rate: 48000,
            channels: 2,
            data,
        })
        .map_err(|e| e.to_string())
    }
    fn write(&mut self, p: Packet) -> std::io::Result<()> {
        let n = p.data.len() / p.channels;
        if n == 0 {
            return Ok(());
        }
        let count = (n as u64 * RATE + p.rate as u64 / 2) / p.rate as u64;
        let start = p.at.saturating_sub(count);
        // Follow contiguous packets through callback jitter. Insert silence for
        // silent loopback intervals, and correct sustained clock drift.
        if self.position.abs_diff(start) > RATE / 32 {
            self.position = start;
            self.file.seek(SeekFrom::Start(44 + 4 * start))?;
        }
        let mut bytes = Vec::with_capacity(count as usize * 4);
        for frame in 0..count {
            let i = (frame * p.rate as u64 / RATE) as usize;
            let offset = i.min(n - 1) * p.channels;
            bytes.extend_from_slice(&p.data[offset].to_le_bytes());
            bytes.extend_from_slice(&p.data[offset + usize::from(p.channels > 1)].to_le_bytes());
        }
        self.file.write_all(&bytes)?;
        self.position += count;
        Ok(())
    }
}
// Rebuild the header after normal stop or recovery. Align even silent tracks
// to the recovered video duration. No audio is collected for a disabled track.
pub fn seal(path: &Path, ms: u64) -> std::io::Result<()> {
    let mut file = OpenOptions::new().write(true).open(path)?;
    let bytes = (ms * RATE * 4 / 1000) as u32;
    let mut header = Vec::from(*b"RIFF");
    header.extend_from_slice(&(bytes + 36).to_le_bytes());
    header.extend_from_slice(b"WAVEfmt ");
    header.extend_from_slice(&16u32.to_le_bytes());
    for value in [1u16, 2] {
        header.extend_from_slice(&value.to_le_bytes());
    }
    header.extend_from_slice(&(RATE as u32).to_le_bytes());
    header.extend_from_slice(&((RATE * 4) as u32).to_le_bytes());
    header.extend_from_slice(&[4, 0, 16, 0]);
    header.extend_from_slice(b"data");
    header.extend_from_slice(&bytes.to_le_bytes());
    file.set_len(44 + bytes as u64)?;
    file.write_all(&header)?;
    file.sync_all()
}

#[test]
fn resample_gap_and_repair() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("audio.wav");
    let mut file = File::create(&path).unwrap();
    file.write_all(&[0; 44]).unwrap();
    let mut a = Audio {
        _stream: None,
        file,
        position: 0,
        packets: sync_channel(1).1,
        failed: Arc::default(),
    };
    a.write(Packet {
        at: 4800,
        rate: 44100,
        channels: 1,
        data: vec![3456; 4410],
    })
    .unwrap();
    a.write(Packet {
        at: 14400,
        rate: 48000,
        channels: 2,
        data: vec![2233; 9600],
    })
    .unwrap();
    drop(a);
    seal(&path, 350).unwrap();
    let data = std::fs::read(path).unwrap();
    assert_eq!(&data[..4], b"RIFF");
    assert_eq!(data.len(), 44 + 350 * 192);
    for (t, v) in [(10, 3456i16), (150, 0), (250, 2233), (330, 0)] {
        let i = 44 + t * 192;
        assert_eq!(&data[i..i + 4], v.to_le_bytes().repeat(2));
    }
}
