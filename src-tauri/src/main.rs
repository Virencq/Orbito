// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    let mut args = std::env::args_os().skip(1);
    if args.next().is_some_and(|arg| arg == "--mcp-stdio-launch") {
        std::process::exit(orbito_lib::mcp_stdio_launch(args));
    }
    orbito_lib::run()
}
