#![cfg_attr(
    all(not(debug_assertions), not(feature = "smoke")),
    windows_subsystem = "windows"
)]
fn main() {
    az_screen::run();
}
