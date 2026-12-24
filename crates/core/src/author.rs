use serde::{Deserialize, Serialize};

/// Who made a change.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Author {
    pub r#type: AuthorType,
    pub name: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AuthorType {
    Owner,
    Guest,
    Agent,
    System,
}

impl Author {
    pub fn owner() -> Self {
        Self {
            r#type: AuthorType::Owner,
            name: "Director".to_owned(),
        }
    }

    pub fn agent(name: impl Into<String>) -> Self {
        Self {
            r#type: AuthorType::Agent,
            name: name.into(),
        }
    }

    pub fn system(name: impl Into<String>) -> Self {
        Self {
            r#type: AuthorType::System,
            name: name.into(),
        }
    }
}
