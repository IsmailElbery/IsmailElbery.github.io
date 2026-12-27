#!/usr/bin/env node
/**
 * Refresh data/project-stats.json from the GitHub and Packagist APIs.
 *
 * - Project list comes from data/projects.json (single source of truth).
 *   Adding a project there is enough for it to be picked up here.
 * - Each source fails independently: on any error (timeout, rate limit,
 *   network) the last good values for that project are preserved.
 * - No credentials in the frontend: GITHUB_TOKEN is read from the
 *   environment (provided by GitHub Actions) and never written to disk.
 * - Output is only rewritten when something actually changed, so the
 *   workflow can skip empty commits.
 */
"use strict";

const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const PROJECTS_FILE = path.join(ROOT, "data", "projects.json");
const STATS_FILE = path.join(ROOT, "data", "project-stats.json");
const TIMEOUT_MS = 15000;
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const PACKAGE_RE = /^[a-z0-9_.-]+\/[a-z0-9_.-]+$/;

async function fetchJson(url, headers) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: Object.assign(
        { "User-Agent": "portfolio-stats-updater", Accept: "application/json" },
        headers || {}
      ),
    });
    if (res.status === 403 || res.status === 429) {
      const remaining = res.headers.get("x-ratelimit-remaining");
      const reset = res.headers.get("x-ratelimit-reset");
      throw new Error(
        `rate limited (HTTP ${res.status}, remaining=${remaining}, reset=${reset})`
      );
    }
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

function githubHeaders() {
  const headers = { Accept: "application/vnd.github+json" };
  if (process.env.GITHUB_TOKEN) {
    headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  }
  return headers;
}

async function githubStats(repo, previous) {
  const data = await fetchJson(
    `https://api.github.com/repos/${repo}`,
    githubHeaders()
  );
  let ciStatus = previous.ciStatus || null;
  try {
    const runs = await fetchJson(
      `https://api.github.com/repos/${repo}/actions/runs?per_page=1&status=completed`,
      githubHeaders()
    );
    const run = runs.workflow_runs && runs.workflow_runs[0];
    if (run) ciStatus = run.conclusion === "success" ? "passing" : "failing";
  } catch (err) {
    console.warn(`  CI status unavailable for ${repo}: ${err.message}`);
  }
  return {
    stars: typeof data.stargazers_count === "number" ? data.stargazers_count : null,
    forks: typeof data.forks_count === "number" ? data.forks_count : null,
    license:
      (data.license && (data.license.spdx_id || data.license.name)) ||
      previous.license ||
      null,
    lastCommit: data.pushed_at || previous.lastCommit || null,
    ciStatus,
  };
}

async function packagistStats(pkg, previous) {
  const data = await fetchJson(`https://packagist.org/packages/${pkg}.json`);
  const info = data.package || {};
  const downloads = info.downloads || {};
  const versions = Object.keys(info.versions || {}).filter(
    (v) => !v.startsWith("dev-")
  );
  const latest = versions.length ? versions[0] : previous.latestVersion || null;
  const license =
    (latest &&
      info.versions[latest] &&
      info.versions[latest].license &&
      info.versions[latest].license[0]) ||
    previous.license ||
    null;
  return {
    downloads: typeof downloads.total === "number" ? downloads.total : null,
    monthlyDownloads:
      typeof downloads.monthly === "number" ? downloads.monthly : null,
    latestVersion: latest,
    license,
  };
}

async function main() {
  const config = JSON.parse(fs.readFileSync(PROJECTS_FILE, "utf8"));
  const projects = config.projects || [];
  let previous = { projects: {} };
  try {
    previous = JSON.parse(fs.readFileSync(STATS_FILE, "utf8"));
  } catch (err) {
    console.warn("No previous stats file — starting fresh.");
  }

  const out = { lastUpdated: null, projects: {} };
  let anySuccess = false;

  for (const project of projects) {
    if (!project.id || typeof project.id !== "string") {
      console.warn("Skipping project without a valid id:", project);
      continue;
    }
    const prev = (previous.projects && previous.projects[project.id]) || {};
    const entry = Object.assign(
      {
        stars: null, forks: null, downloads: null, monthlyDownloads: null,
        latestVersion: null, license: null, ciStatus: null, lastCommit: null,
      },
      prev
    );

    if (project.repository) {
      if (!REPO_RE.test(project.repository)) {
        console.warn(`Invalid repository identifier, skipping: ${project.repository}`);
      } else {
        try {
          Object.assign(entry, await githubStats(project.repository, prev));
          anySuccess = true;
          console.log(`${project.id}: GitHub ok (stars=${entry.stars})`);
        } catch (err) {
          console.warn(`${project.id}: GitHub failed, keeping last good data — ${err.message}`);
        }
      }
    }
    if (project.package) {
      if (!PACKAGE_RE.test(project.package)) {
        console.warn(`Invalid package identifier, skipping: ${project.package}`);
      } else {
        try {
          Object.assign(entry, await packagistStats(project.package, prev));
          anySuccess = true;
          console.log(`${project.id}: Packagist ok (downloads=${entry.downloads})`);
        } catch (err) {
          console.warn(`${project.id}: Packagist failed, keeping last good data — ${err.message}`);
        }
      }
    }
    out.projects[project.id] = entry;
  }

  if (!anySuccess) {
    console.warn("Every source failed — leaving the existing stats file untouched.");
    return;
  }

  out.lastUpdated = new Date().toISOString();
  const next = JSON.stringify(out, null, 2) + "\n";
  let current = "";
  try { current = fs.readFileSync(STATS_FILE, "utf8"); } catch (err) { /* new file */ }

  // Ignore the timestamp when deciding whether anything really changed.
  const strip = (text) => {
    try {
      const parsed = JSON.parse(text);
      delete parsed.lastUpdated;
      return JSON.stringify(parsed);
    } catch (err) { return text; }
  };
  if (strip(current) === strip(next)) {
    console.log("Statistics unchanged — file left as is.");
    return;
  }
  fs.writeFileSync(STATS_FILE, next);
  console.log(`Wrote ${STATS_FILE}`);
}

main().catch((err) => {
  console.error("update-project-stats failed:", err);
  process.exit(1);
});
