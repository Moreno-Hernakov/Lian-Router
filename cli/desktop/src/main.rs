#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(windows)]
mod window;

fn main() {
    #[cfg(windows)]
    if let Err(message) = window::run() {
        window::show_error(message);
    }
    #[cfg(not(windows))]
    eprintln!("LianRouter Console is a Windows WebView2 app.");
}
