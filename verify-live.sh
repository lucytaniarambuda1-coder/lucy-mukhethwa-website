#!/usr/bin/env bash
# Definition of done: wait for the latest production deploy on Netlify to be "ready",
# then run the Playwright suite in e2e/ against the live site.
#
#   ./verify-live.sh                 wait for deploy, then test production
#   SKIP_DEPLOY_WAIT=1 ./verify-live.sh   test what is live now (no deploy check)
#
# Needs NETLIFY_AUTH_TOKEN (Netlify > User settings > Applications > Personal access tokens).
set -euo pipefail
cd "$(dirname "$0")"
CONFIG=e2e/site.config.json
BASE_URL="${BASE_URL:-$(node -p "require('./$CONFIG').baseURL")}"
HOST="$(node -p "new URL('$BASE_URL').host")"
TIMEOUT_MIN="${DEPLOY_TIMEOUT_MIN:-20}"
api() { curl -fsS -H "Authorization: Bearer $NETLIFY_AUTH_TOKEN" "https://api.netlify.com/api/v1/$1"; }

echo "▶ Site: $BASE_URL"
if [[ "${SKIP_DEPLOY_WAIT:-}" == "1" ]]; then
  echo "⚠ SKIP_DEPLOY_WAIT=1: not checking the Netlify deploy. This run does NOT count as verify-live passing."
elif [[ -z "${NETLIFY_AUTH_TOKEN:-}" ]]; then
  echo "✖ NETLIFY_AUTH_TOKEN is not set, so the deploy can't be checked. Add it to ~/.zshrc and open a new terminal." >&2
  exit 2
else
  SITE_ID="$(node -p "require('./$CONFIG').netlifySiteId || ''")"
  if [[ -z "$SITE_ID" ]]; then
    SITE_ID="$(api "sites?filter=all&per_page=200" | HOST="$HOST" node -e '
      let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const h=process.env.HOST;
      const m=JSON.parse(s).find(x=>[x.custom_domain,new URL(x.ssl_url||x.url).host,...(x.domain_aliases||[])].includes(h));
      if(!m){console.error("No Netlify site serves "+h);process.exit(1)} console.log(m.id)})')"
  fi
  SITE="$(api "sites/$SITE_ID")"
  BRANCH="$(node -pe "JSON.parse(process.argv[1]).build_settings?.repo_branch || 'main'" "$SITE")"
  REPO_URL="$(node -pe "JSON.parse(process.argv[1]).build_settings?.repo_url || ''" "$SITE")"
  EXPECT="$( [[ -n "$REPO_URL" ]] && git ls-remote "$REPO_URL" "refs/heads/$BRANCH" 2>/dev/null | cut -f1 || true)"
  echo "▶ Netlify site $SITE_ID, branch $BRANCH, expecting commit ${EXPECT:0:7}"
  deadline=$(( $(date +%s) + TIMEOUT_MIN * 60 ))
  while :; do
    STATE="$(api "sites/$SITE_ID/deploys?per_page=10" | EXPECT="$EXPECT" BRANCH="$BRANCH" node -e '
      let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{
      const ds=JSON.parse(s).filter(d=>d.context==="production"||d.branch===process.env.BRANCH);
      const d=(process.env.EXPECT&&ds.find(x=>x.commit_ref===process.env.EXPECT))||ds[0];
      if(!d){console.log("none");return}
      console.log([d.state,d.id,(d.commit_ref||"").slice(0,7),d.published_at||d.created_at,(d.error_message||"").replace(/\s+/g," ")].join("|"))})')"
    IFS='|' read -r st id ref when err <<<"$STATE"
    case "$st" in
      ready)  echo "✔ Deploy $id (commit $ref) is ready, published $when"; break ;;
      error|rejected) echo "✖ Deploy $id (commit $ref) failed: $err" >&2; exit 1 ;;
      skipped) echo "✔ Deploy for $ref was skipped by Netlify; testing the published deploy"; break ;;
      *) [[ $(date +%s) -gt $deadline ]] && { echo "✖ Deploy still '$st' after ${TIMEOUT_MIN} min" >&2; exit 1; }
         echo "… deploy ${id:-?} (commit ${ref:-?}) is '${st}', waiting"; sleep 15 ;;
    esac
  done
fi

cd e2e
[[ -d node_modules/@playwright/test ]] || npm install --no-audit --no-fund --silent
npx playwright install chromium >/dev/null
BASE_URL="$BASE_URL" npx playwright test "$@"
if [[ "${SKIP_DEPLOY_WAIT:-}" == "1" ]]; then
  echo "✔ Tests passed for $BASE_URL, but the deploy was NOT checked (SKIP_DEPLOY_WAIT=1). This is not a verify-live pass."
else
  echo "✔ verify-live passed for $BASE_URL"
fi
