//! Calls to providers that are paid by use, over HTTP. `alm_core::metered` decides, and this adds up and stores.
//!
//! There is one writer at a time, so nothing comes between adding up a month and setting more aside in it.

use alm_core::author::AuthorType;
use alm_core::metered::{self, Charge, ChargeState, Meter, Month};
use alm_core::providers::Provider;
use alm_core::spending::{Money, check_amount};
use alm_core::{Author, Refusal};
use alm_protocol::{
    CapRequest, MeteredCharge, MeteredSettle, ProviderCap, ProviderCaps, ReserveRequest,
};
use axum::extract::{Path, State};
use axum::{Extension, Json};
use sqlx::SqliteConnection;
use time::OffsetDateTime;
use uuid::Uuid;

use crate::access::ByHand;
use crate::db::{At, Id};
use crate::error::{ApiError, Body};
use crate::{Shared, recovery};

/// `GET /api/providers/caps`
pub(crate) async fn read(State(app): Shared) -> Result<Json<ProviderCaps>, ApiError> {
    // One moment for all of them, whatever is spent meanwhile.
    let mut tx = app.db.reader.begin().await?;
    let month = Month::of(app.clock.now());
    let mut caps = Vec::new();
    for provider in metered::all() {
        caps.push(shown(&mut tx, provider, month).await?);
    }
    Ok(Json(ProviderCaps { caps }))
}

/// `PUT /api/providers/{provider}/cap`
pub(crate) async fn set_cap(
    _: ByHand,
    State(app): Shared,
    Path(id): Path<String>,
    Body(CapRequest { cap_hundredths }): Body<CapRequest>,
) -> Result<Json<ProviderCap>, ApiError> {
    let provider = metered::provider(&id)?;
    let mut tx = app.db.begin().await?;
    let now = app.clock.now();
    if let Some(cap) = cap_hundredths {
        check_amount(cap)?;
        // Taking money away is always fine.
        if cap > 0 {
            recovery::check_thawed(&mut tx).await?;
        }
        sqlx::query(
            "insert into provider_caps (provider, cap, set_at) values ($1, $2, $3)
             on conflict (provider) do update set cap = excluded.cap, set_at = excluded.set_at",
        )
        .bind(&provider.id)
        .bind(stored(cap)?)
        .bind(At(now))
        .execute(&mut *tx)
        .await?;
    } else {
        sqlx::query("delete from provider_caps where provider = $1")
            .bind(&provider.id)
            .execute(&mut *tx)
            .await?;
    }
    let cap = shown(&mut tx, provider, Month::of(now)).await?;
    advance(&mut tx).await?;
    tx.commit().await?;
    app.settings_changed.send_replace(());
    app.metered_changed.send_replace(());
    Ok(Json(cap))
}

/// `POST /api/providers/{provider}/metered/reserve`
///
/// A 200 is the only permission to call the provider, once. When the same try of the job asks again with the same id,
/// because the answer got lost, that sets nothing more aside, and is a new look at the cap. Another try never gets a
/// yes: the one before may have sent it, so from then on the call is unclear.
pub(crate) async fn reserve(
    State(app): Shared,
    Extension(author): Extension<Author>,
    Path(id): Path<String>,
    Body(request): Body<ReserveRequest>,
) -> Result<Json<MeteredCharge>, ApiError> {
    only_worker(&author)?;
    let provider = metered::provider(&id)?;
    let ReserveRequest {
        charge_id,
        attempt,
        estimate_hundredths,
    } = request;
    metered::check_attempt(attempt)?;
    let mut tx = app.db.begin().await?;
    recovery::check_thawed(&mut tx).await?;
    if let Some((mut charge, month)) = load(&mut tx, charge_id).await? {
        let before = charge.state;
        let answered = charge.ask_again(provider, attempt, estimate_hundredths);
        if charge.state != before {
            // The no is kept, so it is written down before anybody hears it.
            end(&mut tx, charge_id, &charge, app.clock.now()).await?;
            tx.commit().await?;
            app.metered_changed.send_replace(());
            return Err(answered.map_or_else(as_answer, |()| odd("a yes to a call that is over")));
        }
        answered.map_err(as_answer)?;
        // The director may have taken the cap back since the first answer. The call stays set aside, because
        // nobody here knows that it never went out. Its worker does, and settles it as `notSent`.
        let meter = add_up(&mut tx, provider, month).await?;
        meter.check_held(provider).map_err(as_answer)?;
        return answer(&mut tx, provider, month, (charge_id, &charge)).await;
    }
    let now = app.clock.now();
    let month = Month::of(now);
    let meter = add_up(&mut tx, provider, month).await?;
    meter
        .check(provider, estimate_hundredths)
        .map_err(as_answer)?;
    let charge = Charge {
        provider: provider.id.clone(),
        attempt,
        estimate: estimate_hundredths,
        state: ChargeState::Reserved,
        charged: None,
    };
    sqlx::query(
        "insert into metered_charges (id, provider, month, estimate, state, reserved_at, attempt)
         values ($1, $2, $3, $4, $5, $6, $7)",
    )
    .bind(Id(charge_id))
    .bind(&charge.provider)
    .bind(month.to_string())
    .bind(stored(charge.estimate)?)
    .bind(charge.state.name())
    .bind(At(now))
    .bind(charge.attempt)
    .execute(&mut *tx)
    .await?;
    advance(&mut tx).await?;
    let done = answer(&mut tx, provider, month, (charge_id, &charge)).await?;
    tx.commit().await?;
    app.metered_changed.send_replace(());
    Ok(done)
}

/// `POST /api/providers/{provider}/metered/settle`
pub(crate) async fn settle(
    State(app): Shared,
    Extension(author): Extension<Author>,
    Path(id): Path<String>,
    Body(request): Body<MeteredSettle>,
) -> Result<Json<MeteredCharge>, ApiError> {
    only_worker(&author)?;
    let provider = metered::provider(&id)?;
    let MeteredSettle {
        charge_id,
        attempt,
        outcome,
    } = request;
    let mut tx = app.db.begin().await?;
    let found = load(&mut tx, charge_id).await?;
    let (mut charge, month) = found
        .filter(|(charge, _)| charge.provider == provider.id)
        .ok_or(ApiError::NotFound)?;
    let is_new = charge.settle(attempt, outcome).map_err(as_answer)?;
    if is_new {
        end(&mut tx, charge_id, &charge, app.clock.now()).await?;
    }
    let done = answer(&mut tx, provider, month, (charge_id, &charge)).await?;
    tx.commit().await?;
    if is_new {
        app.metered_changed.send_replace(());
    }
    if let Some(charged) = charge.charged.filter(|charged| *charged > charge.estimate) {
        let at = |hundredths| Money::at(&provider.id, hundredths);
        let (label, most) = (&provider.label, at(charge.estimate));
        tracing::warn!(
            "{label} charged {}, and {most} was the most it should have",
            at(charged)
        );
    }
    Ok(done)
}

/// Writes down how a call ended.
async fn end(
    db: &mut SqliteConnection,
    id: Uuid,
    charge: &Charge,
    now: OffsetDateTime,
) -> Result<(), ApiError> {
    sqlx::query(
        "update metered_charges set state = $2, charged = $3, settled_at = $4 where id = $1",
    )
    .bind(Id(id))
    .bind(charge.state.name())
    .bind(charge.charged.map(stored).transpose()?)
    .bind(At(now))
    .execute(&mut *db)
    .await?;
    advance(db).await?;
    Ok(())
}

/// The director sets a cap, and only the worker spends under it. He never says what a call cost.
fn only_worker(author: &Author) -> Result<(), ApiError> {
    if author.r#type == AuthorType::Agent {
        return Ok(());
    }
    Err(ApiError::Forbidden(
        "Only the worker sets money aside for a call.",
    ))
}

/// What the director can change, or what is over, is a 409. Anything else about the request itself is a 422.
fn as_answer(refusal: Refusal) -> ApiError {
    if matches!(
        refusal.code,
        "needs_approval" | "cap_reached" | "already_sent" | "already_settled" | "other_attempt"
    ) {
        ApiError::NotNow(refusal)
    } else {
        refusal.into()
    }
}

/// Every change to a cap or a call goes with this, in the same step. Without it a file from before that change would
/// look as new as its backup, and bring back a cap that was taken away.
async fn advance(db: &mut SqliteConnection) -> Result<(), sqlx::Error> {
    sqlx::query("update metered_progress set seq = seq + 1")
        .execute(db)
        .await?;
    Ok(())
}

/// Whether the director allowed anything at all.
pub(crate) async fn has_cap(
    db: &mut SqliteConnection,
    provider: &Provider,
) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar(
        "select exists (select 1 from provider_caps where provider = $1 and cap > 0)",
    )
    .bind(&provider.id)
    .fetch_one(db)
    .await
}

/// How many changes to caps and calls there were.
pub(crate) async fn progress(db: &mut SqliteConnection) -> Result<i64, sqlx::Error> {
    sqlx::query_scalar("select seq from metered_progress")
        .fetch_one(db)
        .await
}

async fn answer(
    db: &mut SqliteConnection,
    provider: &Provider,
    month: Month,
    (charge_id, charge): (Uuid, &Charge),
) -> Result<Json<MeteredCharge>, ApiError> {
    Ok(Json(MeteredCharge {
        charge_id,
        state: charge.state,
        estimate_hundredths: charge.estimate,
        charged_hundredths: charge.charged,
        cap: shown(db, provider, month).await?,
    }))
}

async fn shown(
    db: &mut SqliteConnection,
    provider: &Provider,
    month: Month,
) -> Result<ProviderCap, ApiError> {
    let meter = add_up(db, provider, month).await?;
    Ok(ProviderCap {
        provider: provider.id.clone(),
        unit: provider.billing.unit,
        month: month.to_string(),
        cap_hundredths: meter.cap,
        spent_hundredths: meter.spent,
        reserved_hundredths: meter.reserved,
        remaining_hundredths: meter.left(),
    })
}

async fn add_up(
    db: &mut SqliteConnection,
    provider: &Provider,
    month: Month,
) -> Result<Meter, ApiError> {
    let cap: Option<i64> = sqlx::query_scalar("select cap from provider_caps where provider = $1")
        .bind(&provider.id)
        .fetch_optional(&mut *db)
        .await?;
    let (spent, reserved): (i64, i64) = sqlx::query_as(
        "select coalesce(sum(charged), 0),
             coalesce(sum(estimate) filter (where state in ('reserved', 'unknown')), 0)
         from metered_charges where provider = $1 and month = $2",
    )
    .bind(&provider.id)
    .bind(month.to_string())
    .fetch_one(db)
    .await?;
    Ok(Meter {
        cap: cap.map(read_amount).transpose()?,
        spent: read_amount(spent)?,
        reserved: read_amount(reserved)?,
    })
}

type Row = (String, String, u32, i64, String, Option<i64>);

async fn load(db: &mut SqliteConnection, id: Uuid) -> Result<Option<(Charge, Month)>, ApiError> {
    let row: Option<Row> = sqlx::query_as(
        "select provider, month, attempt, estimate, state, charged from metered_charges where id = $1",
    )
    .bind(Id(id))
    .fetch_optional(db)
    .await?;
    let Some(row) = row else { return Ok(None) };
    let read = read_row(row).ok_or_else(|| odd("a call that ALM can't read"))?;
    Ok(Some(read))
}

fn read_row((provider, month, attempt, estimate, state, charged): Row) -> Option<(Charge, Month)> {
    let state = ChargeState::read(&state)?;
    let charge = Charge {
        provider,
        attempt,
        estimate: u64::try_from(estimate).ok()?,
        state,
        charged: charged.map(u64::try_from).transpose().ok()?,
    };
    let is_whole = charge.estimate > 0
        && (state == ChargeState::Charged) == charge.charged.is_some()
        && !charge.provider.contains('\0');
    is_whole.then_some((charge, Month::read(&month)?))
}

fn stored(hundredths: u64) -> Result<i64, ApiError> {
    i64::try_from(hundredths).map_err(|_too_much| odd("an amount that is too big"))
}

/// SQLite never adds up to less than nothing here. If it did, nothing may be spent on the strength of it.
fn read_amount(stored: i64) -> Result<u64, ApiError> {
    u64::try_from(stored).map_err(|_negative| odd("an amount below zero"))
}

fn odd(what: &'static str) -> ApiError {
    std::io::Error::other(what).into()
}

/// Takes along the calls that can still be read in a damaged file. One that ended there didn't in a backup from
/// before, and what it cost counts.
pub(crate) async fn salvage(
    from: &mut SqliteConnection,
    into: &mut SqliteConnection,
) -> Result<(), sqlx::Error> {
    type Whole = (
        Id,
        String,
        String,
        u32,
        i64,
        String,
        Option<i64>,
        At,
        Option<At>,
    );
    const CALLS: &str =
        "select id, provider, month, attempt, estimate, state, charged, reserved_at, settled_at
         from metered_charges";
    // In a file from before tries were counted, each call was made by a first one.
    const OLDER_CALLS: &str =
        "select id, provider, month, 1, estimate, state, charged, reserved_at, settled_at
         from metered_charges";
    let mut calls: Result<Vec<Whole>, _> = sqlx::query_as(CALLS).fetch_all(&mut *from).await;
    if calls.is_err() {
        calls = sqlx::query_as(OLDER_CALLS).fetch_all(from).await;
    }
    for (id, provider, month, attempt, estimate, state, charged, reserved_at, settled_at) in
        calls.unwrap_or_default()
    {
        let row = (provider, month, attempt, estimate, state, charged);
        let Some((charge, month)) = read_row(row) else {
            continue;
        };
        sqlx::query(
            "insert into metered_charges
                 (id, provider, month, estimate, state, charged, reserved_at, settled_at, attempt)
             values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
             on conflict (id) do update set
                 state = excluded.state, charged = excluded.charged, settled_at = excluded.settled_at
             where state = 'reserved'",
        )
        .bind(id)
        .bind(charge.provider)
        .bind(month.to_string())
        .bind(estimate)
        .bind(charge.state.name())
        .bind(charged)
        .bind(reserved_at)
        .bind(settled_at)
        .bind(charge.attempt)
        .execute(&mut *into)
        .await?;
    }
    Ok(())
}

/// A backup took the place of the database, and calls may have gone out since that nobody knows of any more. So no
/// cap from before allows anything, as with approvals, and a call that wasn't over is unclear.
pub(crate) async fn after_restore(db: &mut SqliteConnection) -> Result<(), sqlx::Error> {
    for sql in [
        "delete from provider_caps",
        "update metered_charges set state = 'unknown' where state = 'reserved'",
    ] {
        sqlx::query(sql).execute(&mut *db).await?;
    }
    Ok(())
}
