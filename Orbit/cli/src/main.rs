// Thin binary: all logic lives in the library (commands::main_entry).
fn main() {
    std::process::exit(argolink::commands::main_entry());
}
