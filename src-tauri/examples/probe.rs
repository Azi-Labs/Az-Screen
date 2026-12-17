//! Run each backend in a separate build. Never encode, persist or print desktop content.
#[cfg(windows)]
fn main() {
    use std::time::Instant;
    unsafe {
        windows_sys::Win32::UI::HiDpi::SetProcessDpiAwarenessContext(
            windows_sys::Win32::UI::HiDpi::DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
        );
    }
    let n = std::env::args()
        .nth(1)
        .and_then(|v| v.parse().ok())
        .unwrap_or(10usize)
        .clamp(1, 100);
    let mut times = Vec::new();
    let mut count = 0;
    for i in 0..n + 5 {
        let start = Instant::now();
        #[cfg(feature = "probe")]
        let result = xcap::Monitor::all()
            .and_then(|screens| {
                count = screens.len();
                for display in screens {
                    let img = display.capture_image()?;
                    std::hint::black_box(img);
                }
                Ok(())
            })
            .map_err(|e| e.to_string());
        #[cfg(not(feature = "probe"))]
        let result = az_screen::probe().map(|c| count = c);
        if let Err(e) = result {
            eprintln!("capture failed {e}");
            continue;
        }
        if i >= 5 {
            times.push(start.elapsed().as_secs_f64() * 1000.);
        }
    }
    times.sort_by(f64::total_cmp);
    let k = times.len();
    let name = if cfg!(feature = "probe-wgc") {
        "XCap WGC"
    } else if cfg!(feature = "probe") {
        "XCap GDI"
    } else {
        "Az-Screen GDI"
    };
    if k == 0 {
        panic!("no valid samples")
    }
    println!(
        "{name} monitors={count} success={k}/{n} p50={:.1}ms p95={:.1}ms max={:.1}ms",
        times[(k - 1) / 2],
        times[(k * 95).div_ceil(100) - 1],
        times[k - 1]
    );
}
#[cfg(not(windows))]
fn main() {
    println!("Use the application on macOS for ScreenCaptureKit measurement")
}
