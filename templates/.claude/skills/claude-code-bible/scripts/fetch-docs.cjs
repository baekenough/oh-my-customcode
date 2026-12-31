#!/usr/bin/env node

/**
 * fetch-docs.cjs
 *
 * Fetches Claude Code official documentation from code.claude.com
 * and saves it locally for reference.
 *
 * Usage:
 *   node fetch-docs.cjs [--force] [--output <dir>]
 *
 * Options:
 *   --force          Skip 24-hour cache check
 *   --output <dir>   Output directory (default: ~/.claude/references/claude-code/);
 *                    --output=<dir> works too
 *
 * Only https addresses are fetched. Any other argument stops the script.
 */

const https = require('https');
const fs = require('fs');
const path = require('path');
const { homedir } = require('os');

// Configuration
const LLMS_TXT_URL = 'https://code.claude.com/docs/llms.txt';
const DEFAULT_OUTPUT_DIR = path.join(homedir(), '.claude', 'references', 'claude-code');
const FETCH_DELAY_MS = 200;
const CACHE_HOURS = 24;
const REQUEST_TIMEOUT_MS = 30000;

// Parse CLI arguments. A mistyped or incomplete argument must not fall back to
// the default output directory.
function parseArgs() {
  const args = {
    force: false,
    outputDir: DEFAULT_OUTPUT_DIR,
  };

  for (let i = 2; i < process.argv.length; i++) {
    const arg = process.argv[i];
    if (arg === '--force') {
      args.force = true;
    } else if (arg === '--output' || arg.startsWith('--output=')) {
      const value = arg === '--output' ? process.argv[++i] : arg.slice('--output='.length);
      if (!value || value.startsWith('--')) {
        throw new Error('--output needs a directory');
      }
      args.outputDir = value;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return args;
}

// Check if cache is fresh
function isCacheFresh(outputDir) {
  const lastUpdatedPath = path.join(outputDir, 'last-updated.txt');

  if (!fs.existsSync(lastUpdatedPath)) {
    return false;
  }

  try {
    const content = fs.readFileSync(lastUpdatedPath, 'utf-8').trim();
    const lastUpdated = new Date(content);
    const now = new Date();
    const hoursSince = (now - lastUpdated) / (1000 * 60 * 60);

    return hoursSince < CACHE_HOURS;
  } catch (error) {
    return false;
  }
}

// Fetch URL with redirect support
function fetchUrl(url, redirects = 0) {
  return new Promise((resolve, reject) => {
    // Checked here for index links and redirect targets alike.
    if (new URL(url).protocol !== 'https:') {
      return reject(new Error(`Only https is supported: ${url}`));
    }

    const request = https.get(url, { timeout: REQUEST_TIMEOUT_MS }, (res) => {
      res.on('error', reject);

      // Handle redirects
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        if (redirects >= 10) {
          return reject(new Error(`Too many redirects: ${url}`));
        }
        try {
          const next = new URL(res.headers.location, url);
          return resolve(fetchUrl(next.href, redirects + 1));
        } catch (error) {
          return reject(error);
        }
      }

      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error(`HTTP ${res.statusCode}: ${url}`));
      }

      res.setEncoding('utf8');
      let data = '';
      res.on('data', (chunk) => data += chunk);
      res.on('end', () => resolve(data));
    });
    request.on('error', reject);
    request.on('timeout', () => {
      reject(new Error(`No response for ${REQUEST_TIMEOUT_MS / 1000} seconds: ${url}`));
      request.destroy();
    });
  });
}

// Extract documentation URLs from llms.txt
function extractDocUrls(llmsTxtContent) {
  const urls = [];

  // Match URLs in markdown links: [title](url) and bare URLs
  const markdownLinkRegex = /\(https?:\/\/code\.claude\.com\/docs\/[^)]+\)/g;
  const bareLinkRegex = /^https?:\/\/code\.claude\.com\/docs\/\S+/gm;

  let match;
  while ((match = markdownLinkRegex.exec(llmsTxtContent)) !== null) {
    // Remove surrounding parentheses
    urls.push(match[0].slice(1, -1));
  }
  while ((match = bareLinkRegex.exec(llmsTxtContent)) !== null) {
    urls.push(match[0]);
  }

  return [...new Set(urls)]; // Remove duplicates
}

// Convert URL to filename
function urlToFilename(url) {
  const urlObj = new URL(url);
  let filename = urlObj.pathname.replace(/^\/docs\//, '').replace(/\/$/, '');

  if (!filename) {
    filename = 'index';
  }

  // Remove language prefix (e.g., "en/") to keep filenames clean
  filename = filename.replace(/^en\//, '');

  // Replace remaining slashes with dashes for nested paths
  filename = filename.replace(/\//g, '-');

  if (!filename.endsWith('.md')) {
    filename += '.md';
  }

  return filename;
}

// Reserve every original name before assigning suffixes. Sort only for naming,
// so a reordered index fetches in its own order but writes to the same paths.
function docFilenames(urls) {
  const names = new Map();
  const used = new Set();
  const collisions = [];

  for (const url of [...urls].sort()) {
    const name = urlToFilename(url);
    const key = name.toLowerCase();
    if (used.has(key)) {
      collisions.push([url, name]);
    } else {
      used.add(key);
      names.set(url, name);
    }
  }

  for (const [url, name] of collisions) {
    const stem = name.slice(0, -3);
    let suffix = 2;
    let candidate;
    do {
      candidate = `${stem}-${suffix++}.md`;
    } while (used.has(candidate.toLowerCase()));
    used.add(candidate.toLowerCase());
    names.set(url, candidate);
  }
  return names;
}

// Sleep utility
function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// Ensure directory exists
function ensureDir(dirPath) {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }
}

// Main execution
async function main() {
  let args;
  try {
    args = parseArgs();
  } catch (error) {
    console.error(`Error: ${error.message}`);
    console.error('Usage: node fetch-docs.cjs [--force] [--output <dir>]');
    process.exit(1);
  }
  const { force, outputDir } = args;

  console.log('Claude Code Documentation Fetcher');
  console.log('==================================\n');

  // Check cache freshness
  if (!force && isCacheFresh(outputDir)) {
    console.log('✓ Cache is fresh (less than 24 hours old)');
    console.log('  Use --force to bypass cache check\n');
    console.log(`Output directory: ${outputDir}`);
    return;
  }

  // Ensure output directory exists
  ensureDir(outputDir);

  const stats = {
    total: 0,
    success: 0,
    failed: 0,
    failures: [],
  };

  try {
    // Step 1: Fetch llms.txt
    console.log('Fetching llms.txt...');
    const llmsTxtContent = await fetchUrl(LLMS_TXT_URL);
    console.log('✓ llms.txt fetched\n');

    // Step 2: Extract documentation URLs
    const docUrls = extractDocUrls(llmsTxtContent);
    const lastUpdatedPath = path.join(outputDir, 'last-updated.txt');

    // Remove the timestamp before the first file is overwritten, so that an interrupted
    // or partly failed run is never treated as a fresh cache.
    fs.rmSync(lastUpdatedPath, { force: true });

    // An index without URLs is a failed fetch: keep the saved index and retry on the next run.
    if (docUrls.length === 0) {
      throw new Error(
        `No documentation URLs found in ${LLMS_TXT_URL}. The index is empty or its format changed; nothing was saved.`
      );
    }

    // Save llms.txt itself
    const llmsTxtPath = path.join(outputDir, 'llms.txt');
    fs.writeFileSync(llmsTxtPath, llmsTxtContent, 'utf-8');

    console.log(`Found ${docUrls.length} documentation URL(s)\n`);
    stats.total = docUrls.length;
    const filenames = docFilenames(docUrls);

    // Step 3: Fetch each documentation page
    for (let i = 0; i < docUrls.length; i++) {
      const url = docUrls[i];
      const filename = filenames.get(url);
      const filepath = path.join(outputDir, filename);

      try {
        console.log(`[${i + 1}/${docUrls.length}] Fetching ${url}...`);
        const content = await fetchUrl(url);
        fs.writeFileSync(filepath, content, 'utf-8');
        console.log(`  ✓ Saved to ${filename}`);
        stats.success++;
      } catch (error) {
        console.log(`  ✗ Failed: ${error.message}`);
        stats.failed++;
        stats.failures.push({ url, error: error.message });
      }

      // Delay between requests
      if (i < docUrls.length - 1) {
        await sleep(FETCH_DELAY_MS);
      }
    }

    const timestamp = stats.failed === 0 ? new Date().toISOString() : null;
    if (timestamp) {
      fs.writeFileSync(lastUpdatedPath, timestamp, 'utf-8');
    }

    // Summary
    console.log('\n==================================');
    console.log('Summary:');
    console.log(`  Total URLs:      ${stats.total}`);
    console.log(`  Downloaded:      ${stats.success}`);
    console.log(`  Failed:          ${stats.failed}`);
    console.log(`  Save location:   ${outputDir}`);
    if (timestamp) console.log(`  Last updated:    ${timestamp}`);

    if (stats.failures.length > 0) {
      console.log('\nFailures:');
      stats.failures.forEach(({ url, error }) => {
        console.log(`  - ${url}`);
        console.log(`    ${error}`);
      });
      process.exitCode = 1;
    }

  } catch (error) {
    console.error('\n✗ Fatal error:', error.message);
    process.exit(1);
  }
}

// Run
main().catch(error => {
  console.error('Unexpected error:', error);
  process.exit(1);
});
