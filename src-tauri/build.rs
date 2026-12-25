fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        use std::process::Command;
        let out = std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap());
        let arch = if std::env::var("CARGO_CFG_TARGET_ARCH").unwrap() == "aarch64" {
            "arm64"
        } else {
            "x86_64"
        };
        println!("cargo:rerun-if-changed=src/capture.m");
        let obj = out.join("capture.o");
        assert!(Command::new("xcrun")
            .args([
                "clang",
                "-arch",
                arch,
                "-mmacosx-version-min=14.0",
                "-fobjc-arc",
                "-fblocks",
                "-c",
                "src/capture.m",
                "-o"
            ])
            .arg(&obj)
            .status()
            .unwrap()
            .success());
        assert!(Command::new("xcrun")
            .args(["ar", "rcs"])
            .arg(out.join("libaznative.a"))
            .arg(obj)
            .status()
            .unwrap()
            .success());
        println!("cargo:rustc-link-search=native={}", out.display());
        println!("cargo:rustc-link-lib=static=aznative");
        for f in [
            "ScreenCaptureKit",
            "AppKit",
            "CoreGraphics",
            "CoreImage",
            "Foundation",
            "Vision",
            "CoreMedia",
            "AVFoundation",
            "AudioToolbox",
            "CoreVideo",
            "ApplicationServices",
            "CFNetwork",
        ] {
            println!("cargo:rustc-link-lib=framework={f}");
        }
    }
    // Use the pinned host binary for both dev and the Tauri sidecar.
    // Cross compilation needs a binary matching TARGET.
    let target = std::env::var("TARGET").unwrap();
    let suffix = if target.contains("windows") {
        ".exe"
    } else {
        ""
    };
    let source = std::path::PathBuf::from(format!("../node_modules/ffmpeg-static/ffmpeg{suffix}"));
    let bin = std::path::PathBuf::from(format!("binaries/az-ffmpeg-{target}{suffix}"));
    println!("cargo:rerun-if-changed={}", source.display());
    if target == std::env::var("HOST").unwrap() {
        let src = source
            .metadata()
            .expect("Run npm ci before compiling Az-Screen");
        if bin.metadata().map_or(true, |old| {
            old.len() != src.len() || old.modified().ok() < src.modified().ok()
        }) {
            std::fs::create_dir_all("binaries").unwrap();
            std::fs::copy(source, bin).expect("stage recording sidecar");
        }
    } else {
        assert!(bin.is_file(), "Supply the target's az-ffmpeg sidecar");
    }
    tauri_build::build()
}
