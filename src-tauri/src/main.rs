#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    blackhole_tasks_lib::run()
}
