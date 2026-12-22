//! NuGet packages of a .NET project: which ones a project uses, searching nuget.org,
//! adding and removing. We do not talk to nuget.org ourselves – the `dotnet` tool the
//! user already has does everything (`dotnet package search`, `dotnet add package`,
//! `dotnet remove package`), with the package sources set up on this computer.

use std::path::Path;
use std::time::Duration;

use serde::Serialize;
use serde_json::Value;
use tokio::process::Command;

/// Windows flag: do not open a black console window for the started program.
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
/// Adding a package downloads it and restores the project – that may take a while.
const LIMIT: Duration = Duration::from_secs(300);

/// One package a project references.
#[derive(Serialize, Debug, PartialEq)]
pub struct Package {
    id: String,
    /// Empty when the version is set elsewhere (central package management).
    version: String,
}

/// A project file (path inside the project folder, with `/`) and its packages.
#[derive(Serialize)]
pub struct Project {
    path: String,
    packages: Vec<Package>,
    /// What the project is built for ("net10.0-windows"); empty when the file does not say.
    framework: String,
}

/// A package as the project really got it after restore.
#[derive(Serialize, Default)]
pub struct Resolved {
    id: String,
    /// The version in use.
    version: String,
    /// The newest version on the feed, when it is newer than the one in use.
    latest: String,
}

/// What a restored project uses: the packages it asks for itself, and the ones those bring along.
#[derive(Serialize, Default)]
pub struct Status {
    top: Vec<Resolved>,
    transitive: Vec<Resolved>,
}

/// The text between `<name>` and `</name>`, the first time it appears.
fn element<'a>(text: &'a str, name: &str) -> Option<&'a str> {
    let start = text.find(&format!("<{name}>"))? + name.len() + 2;
    let end = text[start..].find(&format!("</{name}>"))?;
    Some(text[start..start + end].trim())
}

/// The framework a project file targets; of several (`TargetFrameworks`) the first one.
fn framework(text: &str) -> String {
    element(text, "TargetFramework")
        .or_else(|| element(text, "TargetFrameworks").and_then(|all| all.split(';').next()))
        .unwrap_or_default()
        .trim()
        .to_string()
}

/// Picks the packages out of `dotnet list package --format json`: `list` is the name of the
/// array ("topLevelPackages" / "transitivePackages"). Only the first framework is read.
fn listed(json: &Value, list: &str) -> Vec<Resolved> {
    let frameworks = json["projects"][0]["frameworks"].as_array();
    let packages = frameworks.and_then(|all| all.first()).and_then(|first| first[list].as_array());
    packages
        .into_iter()
        .flatten()
        .map(|package| Resolved {
            id: package["id"].as_str().unwrap_or_default().to_string(),
            version: package["resolvedVersion"].as_str().unwrap_or_default().to_string(),
            latest: package["latestVersion"].as_str().unwrap_or_default().to_string(),
        })
        .collect()
}

/// One search result.
#[derive(Serialize)]
pub struct Found {
    id: String,
    version: String,
    downloads: u64,
    owners: String,
    description: String,
}

/// The value of `name="…"` inside a tag, e.g. `Include` in `<PackageReference Include="X" />`.
fn attribute<'a>(tag: &'a str, name: &str) -> Option<&'a str> {
    let start = tag.find(&format!("{name}=\""))? + name.len() + 2;
    let end = tag[start..].find('"')?;
    Some(&tag[start..start + end])
}

/// Reads the `<PackageReference>` lines of a project file. A project file is simple enough
/// that we look for the tags directly instead of bringing in a whole XML reader.
fn references(text: &str) -> Vec<Package> {
    let mut found = Vec::new();
    // `split` cuts the text at every tag start; the first piece is what precedes the first tag.
    for piece in text.split("<PackageReference").skip(1) {
        let tag = piece.split('>').next().unwrap_or("");
        let Some(id) = attribute(tag, "Include") else { continue };
        // The version is an attribute, or a `<Version>` tag inside the reference.
        let version = attribute(tag, "Version").map(str::to_string).or_else(|| {
            let inner = piece.split("</PackageReference>").next()?;
            let start = inner.find("<Version>")? + "<Version>".len();
            let end = inner[start..].find("</Version>")?;
            Some(inner[start..start + end].trim().to_string())
        });
        found.push(Package { id: id.to_string(), version: version.unwrap_or_default() });
    }
    found.sort_by_key(|package| package.id.to_lowercase());
    found
}

/// A package id or a version: letters, digits, dots, dashes, underscores (and `+` in versions).
/// Anything else – above all a leading dash, which `dotnet` would read as an option – is refused.
fn plain(text: &str) -> Result<&str, String> {
    let fine = !text.is_empty()
        && !text.starts_with('-')
        && text.len() <= 200
        && text.chars().all(|c| c.is_ascii_alphanumeric() || ".-_+".contains(c));
    if fine { Ok(text) } else { Err("This is not a valid package name.".into()) }
}

/// Checks that `project` is a .NET project file inside the project folder and returns it
/// as `dotnet` should get it: relative to the folder, with backslashes. (The checked full
/// path starts with `\\?\` on Windows, which MSBuild cannot digest – so it is not handed on.)
fn project_file(root: &str, project: &str) -> Result<String, String> {
    let path = crate::files::inside(root, project)?;
    let ending = path.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
    if !path.is_file() || !ending.ends_with("proj") {
        return Err("This is not a .NET project file.".into());
    }
    Ok(project.replace('/', "\\"))
}

async fn dotnet(args: &[&str], dir: &Path) -> Result<String, String> {
    let mut command = Command::new("dotnet");
    command
        .args(args)
        .current_dir(dir)
        .env("DOTNET_CLI_UI_LANGUAGE", "en")
        .env("DOTNET_NOLOGO", "1")
        .stdin(std::process::Stdio::null())
        .kill_on_drop(true)
        .creation_flags(CREATE_NO_WINDOW);
    let out = tokio::time::timeout(LIMIT, command.output())
        .await
        .map_err(|_| "NuGet took too long.".to_string())?
        .map_err(|_| "The .NET SDK (dotnet) was not found.".to_string())?;
    let text = String::from_utf8_lossy(&out.stdout).to_string();
    if out.status.success() {
        return Ok(text);
    }
    // What went wrong is in the lines with "error"; without any we show the end of the output.
    let all = format!("{text}\n{}", String::from_utf8_lossy(&out.stderr));
    let errors: Vec<&str> = all.lines().map(str::trim).filter(|line| line.contains("error")).take(4).collect();
    let said = if errors.is_empty() { all.lines().rev().find(|l| !l.trim().is_empty()).unwrap_or("").trim().to_string() } else { errors.join("\n") };
    Err(if said.is_empty() { "NuGet failed.".into() } else { said })
}

/// The .NET projects of the folder with the packages each one references.
#[tauri::command]
pub fn nuget_list(root: String) -> Result<Vec<Project>, String> {
    let base = crate::files::inside(&root, "")?;
    let mut files = Vec::new();
    crate::run::collect_projects(&base, crate::run::DEPTH, &mut files);
    files.sort();
    Ok(files
        .iter()
        .filter_map(|file| {
            let text = std::fs::read_to_string(file).ok()?;
            let path = file.strip_prefix(&base).ok()?.to_string_lossy().replace('\\', "/");
            Some(Project { path, packages: references(&text), framework: framework(&text) })
        })
        .collect())
}

/// Searches the package sources of this computer (usually nuget.org).
#[tauri::command]
pub async fn nuget_search(root: String, query: String) -> Result<Vec<Found>, String> {
    let query = query.trim();
    if query.is_empty() || query.starts_with('-') || query.len() > 100 {
        return Ok(Vec::new());
    }
    let text = dotnet(&["package", "search", query, "--take", "30", "--format", "json", "--verbosity", "detailed"], Path::new(&root)).await?;
    let json: Value = serde_json::from_str(&text).map_err(|_| "NuGet gave an answer we could not read.".to_string())?;
    let mut found: Vec<Found> = Vec::new();
    for source in json["searchResult"].as_array().into_iter().flatten() {
        for package in source["packages"].as_array().into_iter().flatten() {
            let id = package["id"].as_str().unwrap_or_default();
            if id.is_empty() {
                continue;
            }
            let hit = Found {
                id: id.to_string(),
                version: package["latestVersion"].as_str().unwrap_or_default().to_string(),
                downloads: package["totalDownloads"].as_u64().unwrap_or(0),
                owners: package["owners"].as_str().unwrap_or_default().to_string(),
                // Only the beginning: some packages carry a whole page of text here.
                description: package["description"].as_str().unwrap_or_default().chars().take(300).collect(),
            };
            // The same package may come from two sources (Visual Studio keeps old copies on
            // the disk): the one from the real feed – the one with downloads – wins.
            match found.iter_mut().find(|f| f.id.eq_ignore_ascii_case(id)) {
                Some(known) if hit.downloads > known.downloads => *known = hit,
                Some(_) => {}
                None => found.push(hit),
            }
        }
    }
    Ok(found)
}

/// What the project really uses (after restore) and which of its packages have a newer
/// version. Two questions to `dotnet`, one after the other.
#[tauri::command]
pub async fn nuget_status(root: String, project: String) -> Result<Status, String> {
    let file = project_file(&root, &project)?;
    let dir = Path::new(&root);
    let all_args = ["list", file.as_str(), "package", "--include-transitive", "--format", "json"];
    let new_args = ["list", file.as_str(), "package", "--outdated", "--format", "json"];
    let all = dotnet(&all_args, dir).await?;
    let newer = dotnet(&new_args, dir).await;
    let all: Value = serde_json::from_str(&all).map_err(|_| "NuGet gave an answer we could not read.".to_string())?;
    let mut status = Status { top: listed(&all, "topLevelPackages"), transitive: listed(&all, "transitivePackages") };
    // No newer versions known (offline, say) is not an error: the list is shown without them.
    if let Ok(newer) = newer.and_then(|text| serde_json::from_str::<Value>(&text).map_err(|e| e.to_string())) {
        for fresh in listed(&newer, "topLevelPackages") {
            if let Some(mine) = status.top.iter_mut().find(|p| p.id.eq_ignore_ascii_case(&fresh.id)) {
                mine.latest = fresh.latest;
            }
        }
    }
    Ok(status)
}

/// Adds a package to a project (or moves it to another version); empty `version` = the newest.
#[tauri::command]
pub async fn nuget_add(root: String, project: String, id: String, version: String) -> Result<(), String> {
    let file = project_file(&root, &project)?;
    let mut args = vec!["add", file.as_str(), "package", plain(&id)?];
    if !version.is_empty() {
        args.push("--version");
        args.push(plain(&version)?);
    }
    dotnet(&args, Path::new(&root)).await.map(|_| ())
}

/// Removes a package from a project.
#[tauri::command]
pub async fn nuget_remove(root: String, project: String, id: String) -> Result<(), String> {
    let file = project_file(&root, &project)?;
    dotnet(&["remove", file.as_str(), "package", plain(&id)?], Path::new(&root)).await.map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn package_references_are_read() {
        let text = r#"<Project Sdk="Microsoft.NET.Sdk">
  <ItemGroup>
    <PackageReference Include="Newtonsoft.Json" Version="13.0.3" />
    <PackageReference Include="Guna.UI2.WinForms">
      <Version>2.0.4.6</Version>
    </PackageReference>
    <PackageReference Include="Central.Package" />
  </ItemGroup>
</Project>"#;
        let found = references(text);
        assert_eq!(found.len(), 3);
        assert_eq!(found[0], Package { id: "Central.Package".into(), version: "".into() });
        assert_eq!(found[1], Package { id: "Guna.UI2.WinForms".into(), version: "2.0.4.6".into() });
        assert_eq!(found[2], Package { id: "Newtonsoft.Json".into(), version: "13.0.3".into() });
    }

    #[test]
    fn the_target_framework_is_read() {
        assert_eq!(framework("<TargetFramework>net10.0-windows</TargetFramework>"), "net10.0-windows");
        assert_eq!(framework("<TargetFrameworks>net8.0;net48</TargetFrameworks>"), "net8.0");
        assert_eq!(framework("<Project />"), "");
    }

    #[test]
    fn listed_packages_are_read() {
        let json: Value = serde_json::from_str(
            r#"{"projects":[{"frameworks":[{"framework":"net10.0","topLevelPackages":[{"id":"PDFsharp","requestedVersion":"6.2.4","resolvedVersion":"6.2.4","latestVersion":"6.5.1"}],"transitivePackages":[{"id":"Google.Protobuf","resolvedVersion":"3.33.1"}]}]}]}"#,
        )
        .unwrap();
        let top = listed(&json, "topLevelPackages");
        assert_eq!((top[0].id.as_str(), top[0].version.as_str(), top[0].latest.as_str()), ("PDFsharp", "6.2.4", "6.5.1"));
        assert_eq!(listed(&json, "transitivePackages")[0].version, "3.33.1");
        assert!(listed(&serde_json::json!({}), "topLevelPackages").is_empty());
    }

    #[test]
    fn only_plain_names_pass() {
        assert!(plain("Guna.UI2.WinForms").is_ok());
        assert!(plain("1.0.0-beta.2+build").is_ok());
        assert!(plain("--source").is_err());
        assert!(plain("a b").is_err());
        assert!(plain("").is_err());
    }
}
