use alm_core::Refusal;
use alm_core::data::Kind;
use alm_protocol::{SearchResult, SearchResults};
use axum::Json;
use axum::extract::{Query, State};
use serde::Deserialize;
use sqlx::types::Json as Jsonb;
use sqlx::{FromRow, SqlitePool};
use uuid::Uuid;

use crate::Shared;
use crate::db::Id;
use crate::error::{ApiError, check_text};

const MOST: i64 = 50;

/// How much of a long text to show before and after the match.
const AROUND: usize = 60;

#[derive(Debug, Deserialize)]
pub(crate) struct SearchQuery {
    q: String,
    project: Option<Uuid>,
}

/// `GET /api/search`
pub(crate) async fn search(
    State(app): Shared,
    Query(query): Query<SearchQuery>,
) -> Result<Json<SearchResults>, ApiError> {
    let results = find(&app.db.reader, &query.q, query.project).await?;
    Ok(Json(SearchResults { results }))
}

#[derive(Debug, FromRow)]
struct Row {
    #[sqlx(try_from = "Id")]
    id: Uuid,
    kind: String,
    project_id: Option<Id>,
    title: String,
    body: String,
}

/// What a search asks the database. A scan is fast enough at this size and needs no index to keep in
/// step. The binds are its words as patterns, a project, the first word as a start and as
/// a pattern, and the most rows.
const SEARCH: &str = "with projects as materialized (
             select id, deleted from entities
             where kind = 'project'
         ), texts as (
             select entity.id, entity.kind, entity.project_id, entity.updated_at,
                 coalesce(entity.data ->> 'title', entity.data ->> 'name',
                     entity.data ->> 'speaker', '') as title,
                 concat_ws(' ',
                     entity.data ->> 'line', entity.data ->> 'body', entity.data ->> 'idea',
                     entity.data ->> 'premise', entity.data ->> 'action', entity.data ->> 'sound',
                     entity.data ->> 'description', entity.data ->> 'wardrobe',
                     entity.data ->> 'mannerisms', entity.data ->> 'prompt',
                     entity.data ->> 'borrow', entity.data ->> 'reply',
                     entity.data ->> 'rightsNote', entity.data ->> 'sourceUrl',
                     case when entity.kind = 'set' then entity.data ->> 'notes' end,
                     -- Tags, and every line, alternate, note and card.
                     (select group_concat(one.atom, ' ') from json_tree(entity.data) as one
                      where one.type = 'text' and (
                          one.path = '$.tags'
                          or one.key = 'text' and one.path glob '$.*' and one.path not glob '$.*.*'
                          or one.path glob '$.sections[[]*].text'))) as body
             from entities as entity
             left join projects as project on project.id = entity.project_id
             where not entity.deleted and entity.kind not in ('job', 'approval', 'take')
                 and (project.id is null or not project.deleted)
                 and ($2 is null or $2 in (entity.id, entity.project_id)
                     or (entity.project_id is null and entity.kind <> 'project'))
         ), plain as (
             select id, kind, project_id, updated_at, title, body,
                 replace(replace(replace(replace(title, '’', ''''), '‘', ''''), '“', '\"'), '”', '\"')
                     as name,
                 replace(replace(replace(replace(body, '’', ''''), '‘', ''''), '“', '\"'), '”', '\"')
                     as words
             from texts
         )
         select id, kind, project_id, title, body from plain
         where not exists (
             select 1 from json_each($1) as word
             where name || ' ' || words not like word.value escape '\\')
         order by name like $3 escape '\\' desc, name like $4 escape '\\' desc, updated_at desc, id
         limit $5";

/// Everything that holds every word of `query`, names first, then the newest.
pub(crate) async fn find(
    pool: &SqlitePool,
    query: &str,
    project: Option<Uuid>,
) -> Result<Vec<SearchResult>, ApiError> {
    let words: Vec<String> = plain(query).split_whitespace().map(str::to_owned).collect();
    let Some(first) = words.first() else {
        return Err(Refusal::invalid("Type something to look for.").into());
    };
    check_text(&query.into())?;
    let patterns: Vec<String> = words.iter().map(|word| pattern(word)).collect();
    let rows: Vec<Row> = sqlx::query_as(SEARCH)
        .bind(Jsonb(patterns))
        .bind(project.map(Id))
        .bind(format!("{}%", escape(first)))
        .bind(pattern(first))
        .bind(MOST)
        .fetch_all(pool)
        .await?;
    Ok(rows
        .into_iter()
        .filter_map(|row| {
            Some(SearchResult {
                text: excerpt(&row.body, first),
                id: row.id,
                // One from a newer release can't be opened here.
                kind: Kind::try_from(row.kind).ok()?,
                project_id: row.project_id.map(Uuid::from),
                title: row.title,
            })
        })
        .collect())
}

/// Scripts have curly quotes and keyboards have straight ones.
fn plain(text: &str) -> String {
    text.replace(['’', '‘'], "'").replace(['“', '”'], "\"")
}

fn escape(word: &str) -> String {
    word.replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_")
}

fn pattern(word: &str) -> String {
    format!("%{}%", escape(word))
}

/// The words around the first match, or the start when the match is in the title.
fn excerpt(body: &str, word: &str) -> String {
    let letters: Vec<char> = body.chars().collect();
    let lower: Vec<char> = plain(body)
        .chars()
        .map(|letter| letter.to_ascii_lowercase())
        .collect();
    let word: Vec<char> = word
        .chars()
        .map(|letter| letter.to_ascii_lowercase())
        .collect();
    let at = lower
        .windows(word.len().max(1))
        .position(|part| part == word)
        .unwrap_or(0);
    let start = at.saturating_sub(AROUND);
    let end = (at + word.len() + AROUND).min(letters.len());
    let middle: String = letters.get(start..end).unwrap_or_default().iter().collect();
    let before = if start > 0 { "…" } else { "" };
    let after = if end < letters.len() { "…" } else { "" };
    format!("{before}{}{after}", middle.trim())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_excerpt_shows_the_words_around_the_match() {
        assert_eq!(excerpt("It’s ten p.m.", "it's"), "It’s ten p.m.");
        let long = format!("{} needle {}", "a".repeat(200), "b".repeat(200));
        let found = excerpt(&long, "NEEDLE");
        assert!(found.starts_with('…') && found.ends_with('…') && found.contains(" needle "));
        assert_eq!(excerpt("", "x"), "");
    }
}
