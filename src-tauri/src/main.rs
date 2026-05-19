// Prevents an additional console window on Windows for this desktop utility.
#![windows_subsystem = "windows"]

fn main() {
    ddl_sticky_lib::run()
}
