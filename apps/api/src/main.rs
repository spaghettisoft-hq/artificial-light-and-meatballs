//! `alm-api` serves ALM. `alm-api import-storyboard` sends a storyboard to a running server.
//! `alm-api grant` records a spending approval that the director gave somewhere else.

use std::io;
use std::process::ExitCode;

use alm_api::config::{Bind, Config};
use alm_api::grant::Grant;
use alm_api::{Fatal, Server};
use tokio::net::TcpListener;

#[tokio::main]
async fn main() -> ExitCode {
    alm_api::log();
    let args: Vec<String> = std::env::args().skip(1).collect();
    #[expect(
        clippy::disallowed_methods,
        reason = "this is the one place that reads it"
    )]
    let env = |name: &str| std::env::var(name).ok().filter(|value| !value.is_empty());

    let result = match args.split_first() {
        None => match (Config::from_env(env), Bind::from_env(env)) {
            (Ok(config), Ok(bind)) => serve(config, bind).await,
            (Err(error), _) | (_, Err(error)) => Err(error.into()),
        },
        #[cfg(feature = "import")]
        Some((command, rest)) if command == "import-storyboard" => {
            match alm_api::import::Import::from_args(rest, env("ALM_SESSION_FILE")) {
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
            // The file has only what kind of error it was. The story may name a folder.
            let class = alm_api::diagnostics::class(&*error);
            tracing::error!(error_class = class, "{story}");
            ExitCode::FAILURE
        }
    }
}

/// Serves until told to stop.
async fn serve(config: Config, bind: Bind) -> Result<(), Fatal> {
    // Before anybody hears where it is, also from `session.json`, which is there before the start is over. Whoever does
    // may tell it to stop right away.
    let stopped = told_to_stop()?;
    let server = start(config, bind).await?;
    // The secret itself is in no log. The link lets in one browser, and is worth nothing after that.
    let (origin, door) = (server.origin(), server.ticket("/")?);
    tracing::info!("listening on {origin}");
    tracing::info!("open this within 30 seconds to be the director: {door}");
    stopped.await?;
    server.stop().await;
    Ok(())
}

async fn start(config: Config, bind: Bind) -> Result<Server, Fatal> {
    Ok(match bind {
        Bind::Tcp(address) => Server::start(config, TcpListener::bind(address).await?).await?,
        #[cfg(unix)]
        Bind::Unix(path) => Server::start_on_socket(config, &path).await?,
    })
}

/// Listens from the moment this returns. What it returns ends with the first word to stop.
#[cfg(unix)]
fn told_to_stop() -> io::Result<impl Future<Output = io::Result<()>>> {
    use tokio::signal::unix::{SignalKind, signal};

    let (mut stop, mut interrupt) = (
        signal(SignalKind::terminate())?,
        signal(SignalKind::interrupt())?,
    );
    Ok(async move {
        tokio::select! {
            _ = stop.recv() => {}
            _ = interrupt.recv() => {}
        }
        Ok(())
    })
}

#[cfg(windows)]
fn told_to_stop() -> io::Result<impl Future<Output = io::Result<()>>> {
    let mut stop = tokio::signal::windows::ctrl_c()?;
    Ok(async move {
        stop.recv().await;
        Ok(())
    })
}
