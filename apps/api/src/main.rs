//! `alm-api` serves ALM. `alm-api import-storyboard` sends a storyboard to a running server.
//! `alm-api grant` records a spending approval that the director gave somewhere else.

use std::process::ExitCode;

use alm_api::config::Config;
use alm_api::grant::Grant;
use alm_api::import::Import;

#[tokio::main]
async fn main() -> ExitCode {
    tracing_subscriber::fmt().with_ansi(false).init();
    let args: Vec<String> = std::env::args().skip(1).collect();
    #[expect(
        clippy::disallowed_methods,
        reason = "this is the one place that reads it"
    )]
    let env = |name: &str| std::env::var(name).ok().filter(|value| !value.is_empty());

    let result = match args.split_first() {
        None => match Config::from_env(env) {
            Ok(config) => alm_api::run(config).await,
            Err(error) => Err(error.into()),
        },
        Some((command, rest)) if command == "import-storyboard" => {
            match Import::from_args(rest, env("ALM_LOGIN")) {
                Ok(import) => import.run().await.map(|done| tracing::info!("{done}")),
                Err(error) => Err(error),
            }
        }
        Some((command, rest)) if command == "grant" => {
            match (Grant::from_args(rest), Config::from_env(env)) {
                (Ok(grant), Ok(config)) => {
                    grant.run(config).await.map(|done| tracing::info!("{done}"))
                }
                (Err(error), _) => Err(error),
                (_, Err(error)) => Err(error.into()),
            }
        }
        Some((command, _)) => Err(format!("alm-api has no `{command}` command").into()),
    };
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            // Libraries keep the real reason a level or two down.
            let mut story = error.to_string();
            let mut cause = error.source();
            while let Some(reason) = cause {
                story = format!("{story}: {reason}");
                cause = reason.source();
            }
            tracing::error!("{story}");
            ExitCode::FAILURE
        }
    }
}
