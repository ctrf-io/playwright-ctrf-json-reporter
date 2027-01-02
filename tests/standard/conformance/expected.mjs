// Playwright adapter oracle. The shared checker imports neither the reporter
// implementation nor this framework-specific mapping.

// Playwright's worker process (workerIndex, new after each restart) names the
// thread, after the shard label when there is one. A result that never ran in
// a worker has -1 and records no thread.
const thread = (attempt, shardId) =>
	attempt.workerIndex >= 0
		? {
				threadId: `${shardId ? `${shardId}/` : ""}worker-${attempt.workerIndex}`,
			}
		: {};

// Independent ANSI stripping for oracle verification.
const ansiPattern =
	/[\u001b\u009b][[()#;?]*(?:[0-9]{1,4}(?:;[0-9]{0,4})*)?[0-9A-ORZcf-nqry=><]/g;
const stripAnsi = (value) => value.replace(ansiPattern, "");

// CTRF 0.3.0 assertionFailures are attributed strictly to the attempt that
// recorded them. Passing/skipped attempts record `undefined` so the checker
// verifies the property is omitted rather than carried over from a retry.
const assertionFailuresFor = (attempt) => {
	if (!["failed", "timedOut", "interrupted"].includes(attempt.status)) {
		return { assertionFailures: undefined };
	}
	const errors =
		Array.isArray(attempt.errors) && attempt.errors.length > 0
			? attempt.errors
			: attempt.error
				? [attempt.error]
				: [];
	const failures = [];
	for (const error of errors) {
		const failure = {};
		if (error.message !== undefined) failure.message = stripAnsi(error.message);
		if (error.stack !== undefined) failure.trace = stripAnsi(error.stack);
		if (Object.keys(failure).length > 0) failures.push(failure);
	}
	return { assertionFailures: failures.length > 0 ? failures : undefined };
};

// Playwright has no description field: an annotation of type "description" holds
// it. Suite annotations come before the test's own, so the last one is closest.
const description = (annotations = []) => {
	const texts = annotations
		.filter(({ type, description }) => type === "description" && description)
		.map(({ description }) => description);
	return texts.length ? { description: texts.at(-1) } : {};
};

export function expectedReport(native, options = {}) {
	const cases = native.tests.map((test) => {
		const last = test.attempts.at(-1);
		const base = {
			name: test.name,
			testId: options.customIdentity ? `custom:${test.name}` : test.id,
			status: test.expectedCtrfStatus,
			duration: last.duration,
			sourceAttempts: test.attempts.map((attempt) => ({
				// The oracle maps source statuses independently of the adapter
				// under test: a timeout is a failure, an interruption is neither
				// a pass nor a fail.
				status:
					attempt.status === "timedOut"
						? "failed"
						: attempt.status === "interrupted"
							? "other"
							: attempt.status,
				duration: attempt.duration,
			})),
		};
		if (options.minimal) return base;
		return {
			...base,
			start: new Date(last.startTime).getTime(),
			stop: new Date(last.startTime).getTime() + last.duration,
			rawStatus: last.status,
			suite: test.suite,
			tags: test.tags,
			...description(test.annotations),
			type: options.testType ?? "e2e",
			filePath: test.filePath,
			retries: test.attempts.length - 1,
			// Flaky means a pass that followed a failure: an interrupted
			// attempt is neither a pass nor a fail, so it does not count. The
			// reporter computes flaky from the final outcome and retry count
			// alone; both definitions agree on every status combination
			// Playwright can produce within a single run.
			flaky:
				test.expectedCtrfStatus === "passed" &&
				test.attempts
					.slice(0, -1)
					.some((attempt) => ["failed", "timedOut"].includes(attempt.status)),
			stdout: last.stdout,
			stderr: last.stderr,
			...thread(last, options.shardId),
			...assertionFailuresFor(last),
			...(test.attempts.length > 1
				? {
						retryAttempts: test.attempts.slice(0, -1).map((attempt) => ({
							...thread(attempt, options.shardId),
							...assertionFailuresFor(attempt),
						})),
					}
				: {}),
		};
	});
	const summary = { tests: cases.length };
	for (const status of ["passed", "failed", "pending", "skipped", "other"])
		summary[status] = cases.filter((test) => test.status === status).length;
	const environment = {};
	for (const key of [
		"appName",
		"appVersion",
		"buildName",
		"buildNumber",
		"buildUrl",
		"repositoryName",
		"repositoryUrl",
		"commit",
		"branchName",
		"osPlatform",
		"osRelease",
		"osVersion",
		"testEnvironment",
		"shardId",
	]) {
		if (
			options[key] !== undefined &&
			(key !== "buildNumber" || Number.isInteger(options[key]))
		)
			environment[key] = options[key];
	}
	return {
		reportFormat: "CTRF",
		specVersion: "0.3.0",
		generatedBy: "playwright-ctrf-json-reporter",
		...(options.runId ? { runId: options.runId } : {}),
		results: {
			tool: { name: "playwright", version: native.version },
			summary,
			tests: cases,
			environment,
		},
	};
}

export const configuredOptions = {
	runId: "standard-run",
	shardId: "standard-shard",
	appName: "fixture-app",
	appVersion: "2.0.0",
	buildName: "standard-build",
	buildNumber: 0,
	buildUrl: "https://example.test/build/0",
	repositoryName: "fixture-repository",
	repositoryUrl: "https://example.test/repository",
	commit: "fixture-commit",
	branchName: "fixture-branch",
	osPlatform: "fixture-platform",
	osRelease: "fixture-release",
	osVersion: "fixture-version",
	testEnvironment: "fixture-environment",
};
