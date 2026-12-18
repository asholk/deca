// Skeleton smoke tests: the crate links, the embedded catalog parses, the CLI definition is valid.
use argolink::commands::{Cli, Command};
use clap::{CommandFactory, Parser};

#[test]
fn cli_definition_is_valid() {
    Cli::command().debug_assert();
    let cli = Cli::try_parse_from(["argolink", "--json", "models", "--kind", "image"]).expect("parse");
    assert!(cli.json);
    assert!(matches!(cli.command, Command::Models(_)));
}

#[test]
fn embedded_catalog_parses() {
    let catalog = argolink::catalog::embedded().expect("models.json");
    assert_eq!(catalog.models.len(), 21);
    assert!(catalog.model("gpt-image-2").is_some());
}

#[test]
fn ids_and_money_helpers() {
    let id = argolink::ids::new_id("lj");
    assert!(id.starts_with("lj_"));
    assert_eq!(id.len(), 3 + 26);
    assert_eq!(argolink::ids::new_machine_id().len(), 16);
    assert_eq!(argolink::money::format(12_500_000), "12.500000");
    assert_eq!(argolink::money::format(-1), "-0.000001");
}
