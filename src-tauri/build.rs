fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        println!("cargo:rerun-if-changed=src/table_text.m");
        cc::Build::new()
            .file("src/table_text.m")
            .flag("-fobjc-arc")
            .compile("table_text");
        println!("cargo:rustc-link-lib=framework=Vision");
        println!("cargo:rustc-link-lib=framework=CoreText");
        println!("cargo:rustc-link-lib=framework=Foundation");
    }
    tauri_build::build()
}
