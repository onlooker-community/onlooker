#!/usr/bin/env bash
# Does this commit contain anything the named environment has not deployed yet?
#
# Prints `true` or `false`. deploy.yml gates its deploy jobs on the answer.
#
# Usage: scripts/deployable.sh production|staging|website|schema apps|website|schema
#
# WHY THIS IS NOT A DIFF FROM github.event.before
#
# It used to be, and that is onlooker-txcu.7. `github.event.before` is "the
# commit main pointed at before this push", which is only the same thing as
# "the commit we last deployed" when every push deploys. On 2026-09-13 two pull
# requests merged a minute apart: the first push's deploy was cancelled mid
# flight, and the second push then computed its diff from the head the first
# merge had just created. The first merge's own files were not in that range,
# so the filter answered "nothing deployable" and both deploy jobs skipped. Two
# green runs, a change sitting on main that had never been deployed, and no
# failure anywhere to notice it.
#
# Cancellation was one way to open that gap and has since been closed for main,
# but it was never the only one. Any run that does not reach its deploy jobs -
# a runner dying, a failed test, an approval that expires, somebody hitting the
# stop button - leaves the same hole, because the next push still measures from
# a commit rather than from a deploy.
#
# So the question is asked of the thing that actually knows. GitHub records a
# deployment per environment with the commit it deployed, and this script
# anchors on the newest one that SUCCEEDED. A change stays pending until it has
# really shipped, however many pushes happen in between.
#
# PER ENVIRONMENT, not one shared answer. Production sits behind a required
# reviewer, so it can trail staging by hours or days while an approval waits.
# One shared anchor would have to pick which environment to be wrong about:
# anchored on production, staging redeploys everything since the last approval;
# anchored on staging, production treats work as shipped that only ever reached
# staging - and that second one loses changes. Each environment measures from
# its own last success instead.
set -euo pipefail

# Paths whose contents end up in a deployed artifact, per surface.
#
# A surface is a set of things that deploy together and are recorded together.
# `apps` is the API and web app, which deploy to staging and to `production`.
# `website` is onlooker.dev, which deploys only to its own `website`
# environment. They are separate because this script anchors on each
# environment's last SUCCESSFUL deployment: if a website-only change deployed
# through `production`, it would record a production deployment at a commit
# whose API changes never shipped, and they would read as live from then on
# (ONL-277).
#
# Shared inputs count for both. A package, the lockfile or the build config can
# change any bundle, and a redundant deploy costs minutes where a skipped one
# ships nothing.
#
# Anchored at the start of the path, which is load-bearing: unanchored, a
# document that merely mentions `apps/api/` would deploy the entire stack.
# deploy.yml is here because a change to how deploying works has to be able to
# deploy itself; no other workflow can. `apps/(api|web)/` keeps its trailing
# slash so that apps/website/ is not mistaken for apps/web/.
readonly SHARED_PATHS='packages/|package\.json|pnpm-lock\.yaml|turbo\.json|\.github/workflows/deploy\.yml'
readonly APPS_PATHS="^(apps/(api|web)/|${SHARED_PATHS})"
readonly WEBSITE_PATHS="^(apps/website/|${SHARED_PATHS})"
# `schema` is the @onlooker-community/schema package: its npm publish and
# schema.onlooker.dev, which deploy together to the `schema` environment. It
# takes none of SHARED_PATHS but deploy.yml. The site serves the package's
# JSON files as they are, and npm publishes only a version it doesn't have, so
# another package or a lockfile change can't alter what either one ships.
readonly SCHEMA_PATHS='^(packages/schema/|\.github/workflows/deploy\.yml)'

# How far back to look for a successful deployment.
#
# Deep enough to see past a run of failures, shallow enough to stay one cheap
# query. Falling off the end is not a silent wrong answer - it is the same
# "found none" that a fresh repository gives, which deploys.
readonly DEPLOYMENT_SEARCH_DEPTH=50

usage() {
	echo "usage: $(basename "$0") production|staging|website|schema apps|website|schema" >&2
	echo "       $(basename "$0") --match apps|website|schema < changed-file-list" >&2
	echo "       $(basename "$0") --select-sha        < deployments-json" >&2
	echo "       $(basename "$0") --newer-than <sha>  < deployments-json" >&2
	echo "       $(basename "$0") --superseded production|staging|website|schema" >&2
	exit 2
}

# Print the path pattern for a surface. Returns 1 for anything else, so a typo
# in deploy.yml is a usage error rather than a surface that never deploys.
paths_for() {
	case "${1:-}" in
		apps) printf '%s\n' "${APPS_PATHS}" ;;
		website) printf '%s\n' "${WEBSITE_PATHS}" ;;
		schema) printf '%s\n' "${SCHEMA_PATHS}" ;;
		*) return 1 ;;
	esac
}

# Read changed file names on stdin, print whether any of them matches the
# pattern in $1.
#
# Separated from the git and API calls so it can be tested as itself, on real
# file lists, rather than through a stub of something else.
match_paths() {
	# Deliberately not `grep -q`. With -q, grep exits at the first match and
	# closes the pipe beneath it; whatever is upstream then takes SIGPIPE, and
	# `set -o pipefail` turns that into a failed script - on the MATCH path,
	# which is the common one, and only once the input is large enough for the
	# writer to still be writing. A filter that fails intermittently blocks
	# every deploy behind it, which is worse than anything it was built to
	# prevent. Reading the whole list costs nothing at this size.
	#
	# Markdown is dropped first, so a change made only of docs deploys nothing
	# (ONL-251) - except under a src/ directory, where a content collection or
	# a `?raw` import can put it in the bundle. awk reads its whole input and
	# always exits 0, so it neither takes nor causes the SIGPIPE above.
	if awk '!(/\.md$/ && !/\/src\//)' | grep -E "$1" >/dev/null; then
		echo "true"
	else
		echo "false"
	fi
}

# Read a deployments payload on stdin, print the newest commit that deployed
# successfully. Exits 1 when there is none.
#
# The state filter is the point. A deployment record is created when the job
# STARTS, so a deploy that failed, was cancelled, or is still running leaves a
# record naming a commit that never shipped. Anchoring on one of those would
# mark unshipped work as already deployed and skip it from then on - the same
# silent skip this script exists to end, wearing a different hat.
#
# Exiting 1 rather than printing nothing gives the caller a way to tell "looked
# and found none" apart from "could not look", and gives the tests a way to
# tell either apart from a script that is simply broken.
select_sha() {
	local sha=""

	sha="$(jq -r '
		[ .data.repository.deployments.nodes[]?
		  | select(.latestStatus.state == "SUCCESS")
		  | .commitOid
		][0] // ""
	' 2>/dev/null)" || sha=""

	[[ -n "${sha}" ]] || return 1

	printf '%s\n' "${sha}"
}

# Read a deployments payload on stdin, print a successfully deployed commit
# that is newer than $1 - one that has $1 in its history and is not $1. Exits 1
# when there is none.
#
# This is what stops a deploy from moving an environment backwards (ONL-309).
# The deploy jobs queue with one running slot and one pending slot per group,
# and GitHub gives the pending slot to whichever job arrived last, not to the
# newest commit. On 2026-11-22 that let #333's production deploy run after
# #334's and put the older code back.
#
# Every successful record is checked, not just the newest one. A job that
# finds itself superseded skips its deploy steps but still ends green, so
# GitHub records a SUCCESS deployment of its older commit, and that record is
# now the newest. Anchoring on it would let the next commit in between deploy
# over the newer code anyway.
#
# A recorded commit this clone does not have is passed over. Its ancestry
# cannot be known, and answering "not newer" deploys, which is what the job
# did before this check existed.
newer_than() {
	local head="$1" candidate=""

	while IFS= read -r candidate; do
		[[ -n "${candidate}" && "${candidate}" != "${head}" ]] || continue
		git cat-file -e "${candidate}^{commit}" 2>/dev/null || continue

		if git merge-base --is-ancestor "${head}" "${candidate}" 2>/dev/null; then
			printf '%s\n' "${candidate}"
			return 0
		fi
	done < <(jq -r '
		.data.repository.deployments.nodes[]?
		| select(.latestStatus.state == "SUCCESS")
		| .commitOid
	' 2>/dev/null)

	return 1
}

# Ask GitHub for the recent deployments of one environment.
#
# One query rather than a listing plus a status call per deployment: the REST
# deployments endpoint cannot filter or return state, so it would take N+1
# round trips to learn the one thing that matters about each record.
fetch_deployments() {
	local environment="$1" owner_repo="${GITHUB_REPOSITORY:-}"

	if [[ -z "${owner_repo}" ]]; then
		owner_repo="$(gh repo view --json nameWithOwner --jq .nameWithOwner)"
	fi

	gh api graphql \
		-f owner="${owner_repo%%/*}" \
		-f name="${owner_repo##*/}" \
		-f environment="${environment}" \
		-F depth="${DEPLOYMENT_SEARCH_DEPTH}" \
		-f query='
			query($owner: String!, $name: String!, $environment: String!, $depth: Int!) {
				repository(owner: $owner, name: $name) {
					deployments(
						environments: [$environment]
						orderBy: {field: CREATED_AT, direction: DESC}
						first: $depth
					) {
						nodes { commitOid latestStatus { state } }
					}
				}
			}'
}

case "${1:-}" in
	--match)
		pattern="$(paths_for "${2:-}")" || usage
		match_paths "${pattern}"
		exit 0
		;;
	--select-sha)
		select_sha
		exit $?
		;;
	--newer-than)
		[[ -n "${2:-}" ]] || usage
		newer_than "$2"
		exit $?
		;;
	# Prints the newer commit already live in the environment, or nothing. A
	# deploy job runs this once it holds its concurrency group, which is the
	# only point where the answer cannot change before the job acts on it.
	#
	# Failing to look prints nothing, so the job deploys - the behavior before
	# this check. A wrong deploy here is the rollback this guards against, but a
	# wrong skip would hold back code nobody would know to ship.
	--superseded)
		case "${2:-}" in
			production | staging | website | schema) ;;
			*) usage ;;
		esac
		head_sha="${GITHUB_SHA:-$(git rev-parse HEAD)}"
		if ! deployments="$(fetch_deployments "$2" 2>/dev/null)"; then
			echo "deployable: cannot reach the deployments API; deploying rather than guessing" >&2
			exit 0
		fi
		if newer="$(printf '%s' "${deployments}" | newer_than "${head_sha}")"; then
			echo "deployable: $2 already runs ${newer}, which is newer than ${head_sha}" >&2
			printf '%s\n' "${newer}"
		fi
		exit 0
		;;
	production | staging | website | schema) ;;
	*) usage ;;
esac

readonly ENVIRONMENT="$1"
# Checked before anything reaches the network, so a bad surface fails the same
# way offline and in CI.
PATTERN="$(paths_for "${2:-}")" || usage
readonly PATTERN
readonly HEAD_SHA="${GITHUB_SHA:-$(git rev-parse HEAD)}"

# Every failure below answers `true`, and that asymmetry is deliberate. A
# redundant deploy costs a few minutes of CI; a skipped one ships nothing and
# says it succeeded. When this script cannot work out what was last deployed,
# it must not guess that the answer is "everything already".
base_sha=""
if ! deployments="$(fetch_deployments "${ENVIRONMENT}" 2>/dev/null)"; then
	echo "deployable: cannot reach the deployments API; deploying rather than guessing" >&2
	echo "true"
	exit 0
fi

if ! base_sha="$(printf '%s' "${deployments}" | select_sha)"; then
	echo "deployable: ${ENVIRONMENT} has no successful deployment on record; deploying" >&2
	echo "true"
	exit 0
fi

# The recorded commit can be absent from this clone - a force-push that removed
# it, or a fetch too shallow to reach it. `git diff` against a missing object is
# a hard error, and under `set -e` that fails the step and blocks every deploy
# behind it, which is the one outcome this filter must never cause.
if ! git cat-file -e "${base_sha}^{commit}" 2>/dev/null; then
	echo "deployable: ${base_sha} is not in this clone; deploying rather than guessing" >&2
	echo "true"
	exit 0
fi

echo "deployable: ${ENVIRONMENT} last deployed ${base_sha}" >&2

# Captured rather than piped straight through. The list is worth printing - it
# is the whole explanation for the answer, and the run log is where anyone will
# look when the answer surprises them - and `git diff | tee | match` would put
# two more processes in a pipeline whose failure mode is a blocked deploy.
# core.quotePath=false, because its default is true and DEPLOYABLE_PATHS is
# anchored at the start of the path. With quoting on, git renders
# apps/api/src/café.ts as the literal "apps/api/src/caf\303\251.ts" - the
# surrounding double quotes included - and the leading quote defeats the `^`,
# so the file reads as not deployable. That is this filter's worst failure:
# a green run that deployed nothing, which is onlooker-txcu.7 arriving by a
# different door. Every path in this repository is ASCII today, so the flag
# changes nothing yet; it is here so that stays true when one is not.
# scripts/cli-version.sh carries the same flag for the same reason.
changed="$(git -c core.quotePath=false diff --name-only "${base_sha}" "${HEAD_SHA}")"
printf '%s\n' "${changed}" >&2

printf '%s\n' "${changed}" | match_paths "${PATTERN}"
