//! Project recipe discovery (`package.json`, `Cargo.toml`, `Makefile`, `Justfile`,
//! `pyproject.toml`, `.ksforge/workflows.json`) and read-only `~/.ssh/config` host parsing.
//! Strictly local-only: never executes any file it discovers.

use std::collections::BTreeSet;
use std::fs;
use std::path::Path;

use serde::Serialize;

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProjectRecipe {
    pub id: String,
    pub name: String,
    pub command: String,
    pub description: String,
    /// "npm" | "cargo" | "make" | "just" | "python" | "project"
    pub source: &'static str,
    pub cwd: String,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProjectRecipesResult {
    pub root: String,
    pub recipes: Vec<ProjectRecipe>,
    /// Raw text of `.ksforge/workflows.json` if present (parsed & trust-checked in UI).
    pub project_workflows_json: Option<String>,
}

/// Discovers runnable recipes in `dir_path` (or its detected project root).
pub fn discover(dir_path: &str) -> ProjectRecipesResult {
    let root_str = crate::fs_tree::find_project_root(dir_path);
    let root = Path::new(&root_str);
    if !root.is_dir() {
        return ProjectRecipesResult { root: root_str, recipes: Vec::new(), project_workflows_json: None };
    }
    let mut recipes = Vec::new();
    discover_package_json(root, &root_str, &mut recipes);
    discover_cargo_toml(root, &root_str, &mut recipes);
    discover_makefile(root, &root_str, &mut recipes);
    discover_justfile(root, &root_str, &mut recipes);
    discover_pyproject(root, &root_str, &mut recipes);

    let wf_path = root.join(".ksforge").join("workflows.json");
    let project_workflows_json = fs::metadata(&wf_path)
        .ok()
        .filter(|m| m.is_file() && m.len() <= 256 * 1024)
        .and_then(|_| fs::read_to_string(&wf_path).ok());

    ProjectRecipesResult { root: root_str, recipes, project_workflows_json }
}

/// ASCII-only identifier for Cargo binary and just recipe names (`FG-007`): no Unicode letters,
/// leading `-`/`@`, or punctuation beyond `-` and `_`.
fn is_plain_target_name(name: &str) -> bool {
    is_safe_script_name(name) && name.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
}

/// Allows plain npm script names and safe target identifiers without shell metacharacters,
/// whitespace, control characters, or leading `-` flags (`FG-006` / `AST-055`).
fn is_safe_script_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 128
        && !name.starts_with(['-', '@'])
        && name.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b':' | b'.' | b'/' | b'@'))
}

fn discover_package_json(root: &Path, root_str: &str, out: &mut Vec<ProjectRecipe>) {
    let pkg = root.join("package.json");
    let Ok(text) = fs::read_to_string(&pkg) else { return };
    let Ok(val) = serde_json::from_str::<serde_json::Value>(&text) else { return };
    let Some(scripts) = val.get("scripts").and_then(|v| v.as_object()) else { return };
    let runner = if root.join("pnpm-lock.yaml").exists() {
        "pnpm"
    } else if root.join("yarn.lock").exists() {
        "yarn"
    } else if root.join("bun.lockb").exists() || root.join("bun.lock").exists() {
        "bun"
    } else {
        "npm"
    };
    for (name, cmd) in scripts.iter().take(60) {
        let Some(body) = cmd.as_str() else { continue };
        if !is_safe_script_name(name) {
            continue;
        }
        let run_cmd = if runner == "yarn" { format!("yarn {name}") } else { format!("{runner} run {name}") };
        out.push(ProjectRecipe {
            id: format!("pkg:{name}"),
            name: format!("{runner}: {name}"),
            command: run_cmd,
            description: body.chars().take(120).collect(),
            source: "npm",
            cwd: root_str.to_string(),
        });
    }
}

fn discover_cargo_toml(root: &Path, root_str: &str, out: &mut Vec<ProjectRecipe>) {
    let cargo = root.join("Cargo.toml");
    let Ok(text) = fs::read_to_string(&cargo) else { return };
    for (id, name, command, desc) in [
        ("cargo:build", "cargo: build", "cargo build", "Build the Rust crate or workspace"),
        ("cargo:test", "cargo: test", "cargo test", "Run Rust tests"),
        ("cargo:check", "cargo: check", "cargo check", "Type-check without producing binaries"),
        ("cargo:clippy", "cargo: clippy", "cargo clippy --all-targets", "Run Clippy lints"),
    ] {
        out.push(ProjectRecipe {
            id: id.into(),
            name: name.into(),
            command: command.into(),
            description: desc.into(),
            source: "cargo",
            cwd: root_str.to_string(),
        });
    }
    // Find explicit `[[bin]]` names for quick `cargo run --bin <name>`.
    let mut in_bin = false;
    for line in text.lines() {
        let t = line.trim();
        if t.starts_with('[') {
            in_bin = t == "[[bin]]";
            continue;
        }
        if in_bin
            && let Some(rest) = t.strip_prefix("name")
            && let Some((_, rhs)) = rest.split_once('=')
        {
            let bin = rhs.trim().trim_matches('"').trim_matches('\'');
            if is_plain_target_name(bin) {
                out.push(ProjectRecipe {
                    id: format!("cargo:bin:{bin}"),
                    name: format!("cargo run: {bin}"),
                    command: format!("cargo run --bin {bin}"),
                    description: format!("Run binary target {bin}"),
                    source: "cargo",
                    cwd: root_str.to_string(),
                });
            }
        }
    }
}

fn discover_makefile(root: &Path, root_str: &str, out: &mut Vec<ProjectRecipe>) {
    let path = ["Makefile", "makefile", "GNUmakefile"].iter().map(|n| root.join(n)).find(|p| p.is_file());
    let Some(path) = path else { return };
    let Ok(text) = fs::read_to_string(&path) else { return };
    let mut seen = BTreeSet::new();
    for line in text.lines() {
        if line.starts_with('\t') || line.starts_with(' ') || line.starts_with('#') || line.starts_with('.') {
            continue;
        }
        let Some((lhs, rhs)) = line.split_once(':') else { continue };
        if rhs.starts_with('=') {
            continue;
        }
        let target = lhs.trim();
        if !is_safe_script_name(target) || target.contains(['$', '%', ' ', '=']) || !seen.insert(target.to_string()) {
            continue;
        }
        let desc = rhs.split_once("##").map(|(_, c)| c.trim().to_string()).unwrap_or_default();
        out.push(ProjectRecipe {
            id: format!("make:{target}"),
            name: format!("make: {target}"),
            command: format!("make {target}"),
            description: desc,
            source: "make",
            cwd: root_str.to_string(),
        });
        if seen.len() >= 40 {
            break;
        }
    }
}

fn discover_justfile(root: &Path, root_str: &str, out: &mut Vec<ProjectRecipe>) {
    let path = ["justfile", "Justfile", ".justfile"].iter().map(|n| root.join(n)).find(|p| p.is_file());
    let Some(path) = path else { return };
    let Ok(text) = fs::read_to_string(&path) else { return };
    let mut seen = BTreeSet::new();
    for line in text.lines() {
        if line.starts_with([' ', '\t', '#', '@']) || line.starts_with("set ") || line.starts_with("export ") {
            continue;
        }
        let Some((lhs, rhs)) = line.split_once(':') else { continue };
        if rhs.starts_with('=') {
            continue;
        }
        let name = lhs.split_whitespace().next().unwrap_or("");
        if name.starts_with('_') || !is_plain_target_name(name) {
            continue;
        }
        if !seen.insert(name.to_string()) {
            continue;
        }
        out.push(ProjectRecipe {
            id: format!("just:{name}"),
            name: format!("just: {name}"),
            command: format!("just {name}"),
            description: String::new(),
            source: "just",
            cwd: root_str.to_string(),
        });
        if seen.len() >= 40 {
            break;
        }
    }
}

fn discover_pyproject(root: &Path, root_str: &str, out: &mut Vec<ProjectRecipe>) {
    let path = root.join("pyproject.toml");
    let Ok(text) = fs::read_to_string(&path) else { return };
    if text.contains("pytest") {
        out.push(ProjectRecipe {
            id: "py:pytest".into(),
            name: "pytest".into(),
            command: "pytest".into(),
            description: "Run Python tests with pytest".into(),
            source: "python",
            cwd: root_str.to_string(),
        });
    }
}

/// Reads local `~/.ssh/config` `Host` entries (read-only, zero network) for quick SSH tabs.
pub fn ssh_hosts(home: &Path) -> Vec<String> {
    let Ok(text) = fs::read_to_string(home.join(".ssh").join("config")) else { return Vec::new() };
    parse_ssh_hosts(&text)
}

pub fn parse_ssh_hosts(text: &str) -> Vec<String> {
    let mut seen = BTreeSet::new();
    for raw in text.lines() {
        let line = raw.split('#').next().unwrap_or("").trim();
        let mut parts = line.split_whitespace();
        let Some(key) = parts.next() else { continue };
        if !key.eq_ignore_ascii_case("host") {
            continue;
        }
        for h in parts {
            if h.contains(['*', '?', '!']) || h.is_empty() {
                continue;
            }
            seen.insert(h.to_string());
        }
    }
    seen.into_iter().take(80).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn discovers_package_json_makefile_and_cargo_recipes() {
        let d = std::env::temp_dir().join(format!("ksforge-recipes-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        fs::write(d.join("pnpm-lock.yaml"), "").unwrap();
        fs::write(d.join("package.json"), r#"{"scripts":{"dev":"vite","build":"tsc && vite build"}}"#).unwrap();
        fs::write(d.join("Makefile"), "lint: ## Run linters\n\techo lint\n").unwrap();

        let res = discover(d.to_str().unwrap());
        assert!(res.recipes.iter().any(|r| r.command == "pnpm run dev" && r.source == "npm"));
        assert!(res.recipes.iter().any(|r| r.command == "make lint" && r.description == "Run linters"));
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn parses_ssh_hosts_ignoring_wildcards_and_comments() {
        let cfg = "# comment\nHost prod-api staging\n  User deploy\nHost * !bastion\nHost dev.box # inline\n";
        assert_eq!(parse_ssh_hosts(cfg), vec!["dev.box", "prod-api", "staging"]);
    }

    // issue: FG-006
    #[test]
    fn rejects_crafted_package_json_script_and_makefile_target_names() {
        let d = std::env::temp_dir().join(format!("ksforge-recipes-safe-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        fs::write(
            d.join("package.json"),
            r#"{"scripts":{
                "dev":"vite",
                "test:unit":"vitest",
                "build.prod":"vite build",
                "ci/check":"npm test",
                "@scope/task":"echo bad",
                "foo; echo pwned":"echo bad",
                "a && b":"echo bad",
                "$(id)":"echo bad",
                "`id`":"echo bad",
                "--flag":"echo bad",
                "bad space":"echo bad",
                "a|b":"echo bad",
                "a\"b":"echo bad",
                "a'b":"echo bad"
            }}"#,
        )
        .unwrap();
        fs::write(
            d.join("Makefile"),
            "lint: ## Safe target\n\techo lint\nfoo;evil: ## Bad\n\techo bad\n--opt: ## Bad flag\n\techo bad\n",
        )
        .unwrap();

        let res = discover(d.to_str().unwrap());
        let npm_cmds: Vec<_> = res.recipes.iter().filter(|r| r.source == "npm").map(|r| r.command.as_str()).collect();
        assert_eq!(
            npm_cmds,
            vec!["npm run build.prod", "npm run ci/check", "npm run dev", "npm run test:unit"]
        );
        let make_cmds: Vec<_> = res.recipes.iter().filter(|r| r.source == "make").map(|r| r.command.as_str()).collect();
        assert_eq!(make_cmds, vec!["make lint"]);
        let _ = fs::remove_dir_all(&d);
    }
}
