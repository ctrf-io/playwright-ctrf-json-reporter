import { identityValue, testIdentity, type IdentityOptions } from "./identity";
import path from "node:path";
import fs from "node:fs";
import crypto from "node:crypto";

import type {
	Suite,
	Reporter,
	TestCase,
	TestResult,
	FullConfig,
	TestError,
	TestStep,
	WorkerInfo,
} from "@playwright/test/reporter";

import type {
	TestStatus,
	CTRFReport,
	Test,
	Environment,
	Attachment,
	RetryAttempt,
	AssertionFailure,
} from "ctrf";
import { CURRENT_SPEC_VERSION } from "ctrf";

import { CTRF_RUNTIME_MESSAGE_CONTENT_TYPE } from "./adapter";
import type { CtrfRuntimeMessage } from "./adapter";
import { stripAnsi } from "./strip-ansi";

interface ReporterConfigOptions extends IdentityOptions {
	outputFile?: string;
	outputDir?: string;
	minimal?: boolean;
	screenshot?: boolean;
	annotations?: boolean;
	testType?: string;
	runId?: string | undefined;
	appName?: string | undefined;
	appVersion?: string | undefined;
	osPlatform?: string | undefined;
	osRelease?: string | undefined;
	osVersion?: string | undefined;
	buildName?: string | undefined;
	buildNumber?: number | undefined;
	buildUrl?: string | undefined;
	repositoryName?: string | undefined;
	repositoryUrl?: string | undefined;
	branchName?: string | undefined;
	commit?: string | undefined;
	testEnvironment?: string | undefined;
}

class GenerateCtrfReport implements Reporter {
	readonly ctrfReport: CTRFReport;
	readonly ctrfEnvironment: Environment;
	readonly reporterConfigOptions: ReporterConfigOptions;
	readonly reporterName = "playwright-ctrf-json-reporter";
	readonly defaultOutputFile = "ctrf-report.json";
	readonly defaultOutputDir = "ctrf";
	private suite: Suite | undefined;
	private startTime: number | undefined;
	private readonly globalErrors: Record<string, unknown>[] = [];

	constructor(config?: Partial<ReporterConfigOptions>) {
		this.reporterConfigOptions = {
			runId: config?.runId ?? undefined,
			shardId: identityValue(config?.shardId, "shardId"),
			testIdResolver: config?.testIdResolver,
			outputFile: config?.outputFile ?? this.defaultOutputFile,
			outputDir: config?.outputDir ?? this.defaultOutputDir,
			minimal: config?.minimal ?? false,
			screenshot: config?.screenshot ?? false,
			annotations: config?.annotations ?? false,
			testType: config?.testType ?? "e2e",
			appName: config?.appName ?? undefined,
			appVersion: config?.appVersion ?? undefined,
			osPlatform: config?.osPlatform ?? undefined,
			osRelease: config?.osRelease ?? undefined,
			osVersion: config?.osVersion ?? undefined,
			buildName: config?.buildName ?? undefined,
			buildNumber: config?.buildNumber ?? undefined,
			buildUrl: config?.buildUrl ?? undefined,
			repositoryName: config?.repositoryName ?? undefined,
			repositoryUrl: config?.repositoryUrl ?? undefined,
			branchName: config?.branchName ?? undefined,
			commit: config?.commit ?? undefined,
			testEnvironment: config?.testEnvironment ?? undefined,
		};

		this.ctrfReport = {
			reportFormat: "CTRF",
			specVersion: CURRENT_SPEC_VERSION,
			reportId: crypto.randomUUID(),
			...(this.reporterConfigOptions.runId
				? { runId: this.reporterConfigOptions.runId }
				: {}),
			timestamp: new Date().toISOString(),
			generatedBy: "playwright-ctrf-json-reporter",
			results: {
				tool: {
					name: "playwright",
				},
				summary: {
					tests: 0,
					passed: 0,
					failed: 0,
					pending: 0,
					skipped: 0,
					other: 0,
					start: 0,
					stop: 0,
				},
				tests: [],
			},
		};

		this.ctrfEnvironment = {};
	}

	onBegin(config: FullConfig, suite: Suite): void {
		this.suite = suite;
		this.startTime = Date.now();
		this.ctrfReport.results.summary.start = this.startTime;
		this.ctrfReport.results.tool.version = config.version;

		if (
			!fs.existsSync(
				this.reporterConfigOptions.outputDir ?? this.defaultOutputDir,
			)
		) {
			fs.mkdirSync(
				this.reporterConfigOptions.outputDir ?? this.defaultOutputDir,
				{ recursive: true },
			);
		}

		this.setEnvironmentDetails(this.reporterConfigOptions);
		if (!this.ctrfEnvironment.shardId && config.shard)
			this.ctrfEnvironment.shardId = `${config.shard.current}-of-${config.shard.total}`;

		if (this.hasEnvironmentDetails(this.ctrfEnvironment)) {
			this.ctrfReport.results.environment = this.ctrfEnvironment;
		}

		this.setFilename(
			this.reporterConfigOptions.outputFile ?? this.defaultOutputFile,
		);
	}

	/**
	 * Collect run-level ("global") errors.
	 *
	 * Playwright reports failures that belong to the run rather than to a single
	 * test through this hook: unhandled exceptions in a worker, global
	 * setup/teardown failures and config errors. They are surfaced in the CTRF
	 * report under `results.extra.errors`, because the CTRF schema has no
	 * dedicated field for them.
	 */
	onError(error: TestError, workerInfo?: WorkerInfo): void {
		const serialized = this.serializeGlobalError(error);

		if (workerInfo !== undefined) {
			serialized.workerIndex = workerInfo.workerIndex;
		}

		this.globalErrors.push(serialized);
	}

	onEnd(): void {
		const stop = Date.now();
		this.ctrfReport.results.summary.stop = stop;
		if (this.startTime !== undefined) {
			this.ctrfReport.results.summary.duration = stop - this.startTime;
		}

		if (this.globalErrors.length > 0) {
			this.ctrfReport.results.extra = {
				...this.ctrfReport.results.extra,
				errors: this.globalErrors,
			};
		}

		if (this.suite !== undefined) {
			if (this.suite.allTests().length > 0) {
				this.processSuite(this.suite);

				this.ctrfReport.results.summary.suites = this.countSuites(this.suite);
			}
		}
		this.writeReportToFile(this.ctrfReport);
	}

	/**
	 * Serialize a global error into a JSON-safe object, omitting absent fields
	 * rather than emitting explicit `undefined` values.
	 */
	serializeGlobalError(error: TestError): Record<string, unknown> {
		const serialized: Record<string, unknown> = {};

		if (error.message !== undefined) {
			serialized.message = stripAnsi(error.message);
		}
		if (error.stack !== undefined) {
			serialized.stack = stripAnsi(error.stack);
		}
		if (error.location !== undefined) {
			serialized.location = error.location;
		}
		if (error.snippet !== undefined) {
			serialized.snippet = stripAnsi(error.snippet);
		}
		if (typeof error.value === "string") {
			serialized.value = stripAnsi(error.value);
		} else if (
			typeof error.value === "number" ||
			typeof error.value === "boolean"
		) {
			serialized.value = error.value;
		}

		return serialized;
	}

	printsToStdio(): boolean {
		return false;
	}

	processSuite(suite: Suite): void {
		for (const test of suite.tests) {
			this.processTest(test);
		}

		for (const childSuite of suite.suites) {
			this.processSuite(childSuite);
		}
	}

	processTest(testCase: TestCase): void {
		if (testCase.results.length === 0) {
			return;
		}
		const latestResult = testCase.results[testCase.results.length - 1];
		if (latestResult !== undefined) {
			const status = this.getCtrfTestStatus(testCase, latestResult);
			this.updateCtrfTestResultsFromTestResult(
				testCase,
				latestResult,
				this.ctrfReport,
				status,
			);
			this.updateSummaryFromTestStatus(status, this.ctrfReport);
		}
	}

	setFilename(filename: string): void {
		if (filename.endsWith(".json")) {
			this.reporterConfigOptions.outputFile = filename;
		} else {
			this.reporterConfigOptions.outputFile = `${filename}.json`;
		}
	}

	updateCtrfTestResultsFromTestResult(
		testCase: TestCase,
		testResult: TestResult,
		ctrfReport: CTRFReport,
		status: TestStatus,
	): void {
		// Identity and outcome are always emitted, even in minimal reports.
		// Playwright's `testCase.id` is stable across runs and machines and
		// distinct per project, matching one `tests[]` entry per project.
		const test: Test = {
			testId: this.reporterConfigOptions.testIdResolver
				? testIdentity(
						"playwright",
						{
							name: testCase.title,
							filePath: testCase.location.file,
							suite: this.buildSuitePath(testCase),
						},
						this.reporterConfigOptions,
					)
				: testCase.id,
			executionId: crypto.randomUUID(),
			attemptId: crypto.randomUUID(),
			name: testCase.title,
			status,
			duration: testResult.duration,
		};

		if (this.reporterConfigOptions.minimal === false) {
			test.start = this.updateStart(testResult.startTime);
			test.stop = this.calculateStopTime(
				testResult.startTime,
				testResult.duration,
			);
			test.message = this.extractFailureDetails(testResult).message;
			test.trace = this.extractFailureDetails(testResult).trace;
			test.snippet = this.extractFailureDetails(testResult).snippet;
			const assertionFailures = this.extractAssertionFailures(testResult);
			if (assertionFailures !== undefined) {
				test.assertionFailures = assertionFailures;
			}
			test.rawStatus = testResult.status;
			test.description = this.extractDescription(testCase);
			test.tags = testCase.tags ?? [];
			test.type = this.reporterConfigOptions.testType ?? "e2e";
			test.filePath = testCase.location.file;
			test.retries = testResult.retry;
			test.threadId = this.threadIdFor(testResult);
			test.flaky =
				status === "passed" &&
				testResult.status === "passed" &&
				testResult.retry > 0;
			test.steps = [];
			if (testResult.steps.length > 0) {
				testResult.steps.forEach((step) => {
					this.processStep(test, step);
				});
			}
			if (this.reporterConfigOptions.screenshot === true) {
				test.screenshot = this.extractScreenshotBase64(testResult);
			}
			test.suite = this.buildSuitePath(testCase);
			if (
				this.extractMetadata(testResult)?.name !== undefined ||
				this.extractMetadata(testResult)?.version !== undefined
			)
				test.browser = `${
					this.extractMetadata(testResult)?.name
				} ${this.extractMetadata(testResult)?.version}`;
			test.attachments = this.filterValidAttachments(testResult.attachments);
			test.stdout = testResult.stdout.map((item) =>
				Buffer.isBuffer(item) ? item.toString() : String(item),
			);
			test.stderr = testResult.stderr.map((item) =>
				Buffer.isBuffer(item) ? item.toString() : String(item),
			);
			if (this.reporterConfigOptions.annotations === true) {
				test.extra = { annotations: testCase.annotations };
			}

			const runtimeData = this.extractRuntimeData(testResult);
			if (runtimeData !== null) {
				test.extra = { ...test.extra, ...runtimeData };
			}

			if (testCase.results.length > 1) {
				const retryResults = testCase.results.slice(0, -1);
				test.retryAttempts = [];

				for (let i = 0; i < retryResults.length; i++) {
					const retryResult = retryResults[i];
					const retryAttempt: RetryAttempt = {
						attempt: i + 1,
						attemptId: crypto.randomUUID(),
						status: this.mapPlaywrightStatusToCtrf(retryResult.status),
						duration: retryResult.duration,
						message: this.extractFailureDetails(retryResult).message,
						trace: this.extractFailureDetails(retryResult).trace,
						snippet: this.extractFailureDetails(retryResult).snippet,
						attachments: this.filterValidAttachments(
							retryResult.attachments ?? [],
						),
						threadId: this.threadIdFor(retryResult),
					};
					const retryAssertionFailures =
						this.extractAssertionFailures(retryResult);
					if (retryAssertionFailures !== undefined) {
						retryAttempt.assertionFailures = retryAssertionFailures;
					}
					test.retryAttempts.push(retryAttempt);
				}
			}
		}

		ctrfReport.results.tests.push(test);
	}

	updateSummaryFromTestStatus(
		status: TestStatus,
		ctrfReport: CTRFReport,
	): void {
		ctrfReport.results.summary.tests++;

		if (status in ctrfReport.results.summary) {
			ctrfReport.results.summary[status]++;
		} else {
			ctrfReport.results.summary.other++;
		}
	}

	getCtrfTestStatus(testCase: TestCase, testResult: TestResult): TestStatus {
		if (
			testResult.status === testCase.expectedStatus &&
			testResult.status !== "skipped"
		) {
			return "passed";
		}

		if (
			testResult.status === "passed" &&
			testCase.expectedStatus === "failed"
		) {
			return "failed";
		}

		return this.mapPlaywrightStatusToCtrf(testResult.status);
	}

	mapPlaywrightStatusToCtrf(testStatus: string): TestStatus {
		switch (testStatus) {
			case "passed":
				return "passed";
			case "failed":
			case "timedOut":
				return "failed";
			case "skipped":
				return "skipped";
			case "pending":
				return "pending";
			case "interrupted":
				return "other";
			default:
				return "other";
		}
	}

	setEnvironmentDetails(reporterConfigOptions: ReporterConfigOptions): void {
		if (reporterConfigOptions.shardId !== undefined)
			this.ctrfEnvironment.shardId = identityValue(
				reporterConfigOptions.shardId,
				"shardId",
			);
		if (reporterConfigOptions.appName !== undefined) {
			this.ctrfEnvironment.appName = reporterConfigOptions.appName;
		}
		if (reporterConfigOptions.appVersion !== undefined) {
			this.ctrfEnvironment.appVersion = reporterConfigOptions.appVersion;
		}
		if (reporterConfigOptions.osPlatform !== undefined) {
			this.ctrfEnvironment.osPlatform = reporterConfigOptions.osPlatform;
		}
		if (reporterConfigOptions.osRelease !== undefined) {
			this.ctrfEnvironment.osRelease = reporterConfigOptions.osRelease;
		}
		if (reporterConfigOptions.osVersion !== undefined) {
			this.ctrfEnvironment.osVersion = reporterConfigOptions.osVersion;
		}
		if (reporterConfigOptions.buildName !== undefined) {
			this.ctrfEnvironment.buildName = reporterConfigOptions.buildName;
		}
		if (reporterConfigOptions.buildNumber !== undefined) {
			if (Number.isInteger(reporterConfigOptions.buildNumber)) {
				this.ctrfEnvironment.buildNumber = reporterConfigOptions.buildNumber;
			} else {
				console.warn(
					"[CTRF] buildNumber must be a finite integer; omitting invalid value.",
				);
			}
		}
		if (reporterConfigOptions.buildUrl !== undefined) {
			this.ctrfEnvironment.buildUrl = reporterConfigOptions.buildUrl;
		}
		if (reporterConfigOptions.repositoryName !== undefined) {
			this.ctrfEnvironment.repositoryName =
				reporterConfigOptions.repositoryName;
		}
		if (reporterConfigOptions.repositoryUrl !== undefined) {
			this.ctrfEnvironment.repositoryUrl = reporterConfigOptions.repositoryUrl;
		}
		if (reporterConfigOptions.branchName !== undefined) {
			this.ctrfEnvironment.branchName = reporterConfigOptions.branchName;
		}
		if (reporterConfigOptions.commit !== undefined) {
			this.ctrfEnvironment.commit = reporterConfigOptions.commit;
		}
		if (reporterConfigOptions.testEnvironment !== undefined) {
			this.ctrfEnvironment.testEnvironment =
				reporterConfigOptions.testEnvironment;
		}
	}

	hasEnvironmentDetails(environment: Environment): boolean {
		return Object.keys(environment).length > 0;
	}

	extractMetadata(testResult: TestResult): any {
		const metadataAttachment = testResult.attachments.find(
			(attachment) => attachment.name === "metadata.json",
		);
		if (
			metadataAttachment?.body !== null &&
			metadataAttachment?.body !== undefined
		) {
			try {
				const metadataRaw = metadataAttachment.body.toString("utf-8");
				return JSON.parse(metadataRaw);
			} catch (e) {
				if (e instanceof Error) {
					console.error(`Error parsing browser metadata: ${e.message}`);
				} else {
					console.error(
						"An unknown error occurred in parsing browser metadata",
					);
				}
			}
		}
		return null;
	}

	/**
	 * Deep merge with array concatenation.
	 * Arrays are concatenated, objects are recursively merged, primitives overwrite.
	 */
	private deepMerge(
		target: Record<string, unknown>,
		source: Record<string, unknown>,
	): Record<string, unknown> {
		const result = { ...target };

		for (const [key, sourceValue] of Object.entries(source)) {
			const targetValue = result[key];

			if (Array.isArray(sourceValue)) {
				result[key] = Array.isArray(targetValue)
					? [...targetValue, ...sourceValue]
					: [...sourceValue];
			} else if (
				sourceValue !== null &&
				typeof sourceValue === "object" &&
				!Array.isArray(sourceValue)
			) {
				result[key] =
					targetValue !== null &&
					typeof targetValue === "object" &&
					!Array.isArray(targetValue)
						? this.deepMerge(
								targetValue as Record<string, unknown>,
								sourceValue as Record<string, unknown>,
							)
						: { ...sourceValue };
			} else {
				result[key] = sourceValue;
			}
		}

		return result;
	}

	/**
	 * Extract and merge runtime data from CTRF message attachments.
	 *
	 * Runtime messages are internal transport artifacts used to send data from
	 * test code to the reporter via test.info().attach(). They are identified
	 * by the CTRF_RUNTIME_MESSAGE_CONTENT_TYPE content type.
	 *
	 * ## Merge Semantics (deep merge with array concatenation)
	 *
	 * Messages are processed in attachment order with intelligent merging:
	 * - Arrays: Concatenated across calls (duplicates allowed)
	 * - Objects: Deep merged (nested keys preserved)
	 * - Primitives: Later values overwrite earlier ones
	 *
	 * @param testResult - The test result containing attachments
	 * @returns Merged runtime data or null if no CTRF messages found
	 */
	extractRuntimeData(testResult: TestResult): Record<string, unknown> | null {
		const runtimeData: Record<string, unknown> = {};
		let hasData = false;

		for (const attachment of testResult.attachments) {
			if (attachment.contentType !== CTRF_RUNTIME_MESSAGE_CONTENT_TYPE) {
				continue;
			}

			if (attachment.body === undefined) {
				continue;
			}

			try {
				const message = JSON.parse(
					attachment.body.toString("utf-8"),
				) as CtrfRuntimeMessage;

				if (message.type === "metadata" && message.data !== null) {
					Object.assign(runtimeData, this.deepMerge(runtimeData, message.data));
					hasData = true;
				}
			} catch (e) {
				if (e instanceof Error) {
					console.error(`Error parsing CTRF runtime message: ${e.message}`);
				}
			}
		}

		return hasData ? runtimeData : null;
	}

	/** Convert a Playwright test start time to Unix epoch milliseconds. */
	updateStart(startTime: Date): number {
		return startTime.getTime();
	}

	/**
	 * CTRF threadId for one Playwright attempt: the worker process that ran it
	 * (`workerIndex`; a restarted worker gets a new one). When this report labels
	 * a shard, the label comes first (`2-of-4/worker-0`), so threads stay
	 * distinct when shard reports are merged. `playwright merge-reports`
	 * renumbers `workerIndex` across shards itself. Omitted for a result that
	 * never ran in a worker (index -1).
	 */
	threadIdFor(testResult: TestResult): string | undefined {
		const { workerIndex } = testResult;
		if (!(workerIndex >= 0)) return undefined;
		const { shardId } = this.ctrfEnvironment;
		return shardId
			? `${shardId}/worker-${workerIndex}`
			: `worker-${workerIndex}`;
	}

	/**
	 * CTRF description for a test. Playwright has no description field, so it is
	 * read from annotations of type `description`. Annotations from describe
	 * blocks come before the test's own, so the last one with text wins.
	 */
	extractDescription(testCase: TestCase): string | undefined {
		return testCase.annotations?.findLast(
			({ type, description }) => type === "description" && description?.trim(),
		)?.description;
	}

	/** Calculate a Playwright test stop time in Unix epoch milliseconds. */
	calculateStopTime(startTime: Date, duration: number): number {
		return startTime.getTime() + duration;
	}

	buildSuitePath(test: TestCase): string[] {
		const pathComponents: string[] = [];
		let currentSuite: Suite | undefined = test.parent;

		while (currentSuite !== undefined) {
			if (currentSuite.title !== "") {
				pathComponents.unshift(currentSuite.title);
			}
			currentSuite = currentSuite.parent;
		}

		return pathComponents;
	}

	extractScreenshotBase64(testResult: TestResult): string | undefined {
		const screenshotAttachment = testResult.attachments.find(
			(attachment) =>
				attachment.name === "screenshot" &&
				(attachment.contentType === "image/jpeg" ||
					attachment.contentType === "image/png"),
		);

		return screenshotAttachment?.body?.toString("base64");
	}

	extractFailureDetails(testResult: TestResult): Partial<Test> {
		if (
			(testResult.status === "failed" ||
				testResult.status === "timedOut" ||
				testResult.status === "interrupted") &&
			testResult.error !== undefined
		) {
			const failureDetails: Partial<Test> = {};
			if (testResult.error.message !== undefined) {
				failureDetails.message = stripAnsi(testResult.error.message);
			}
			if (testResult.error.stack !== undefined) {
				failureDetails.trace = stripAnsi(testResult.error.stack);
			}
			if (testResult.error.snippet !== undefined) {
				failureDetails.snippet = stripAnsi(testResult.error.snippet);
			}
			return failureDetails;
		}
		return {};
	}

	/**
	 * Extract CTRF 0.3.0 `assertionFailures` attributable to a single attempt.
	 *
	 * Uses `testResult.errors` when populated (e.g. multiple soft assertions)
	 * and falls back to `[testResult.error]` when only the single error field is
	 * set. Never infers `expected` or `actual` from diagnostic message text, and
	 * omits empty entries and empty arrays to satisfy the schema constraints.
	 */
	extractAssertionFailures(
		testResult: TestResult,
	): AssertionFailure[] | undefined {
		if (
			testResult.status !== "failed" &&
			testResult.status !== "timedOut" &&
			testResult.status !== "interrupted"
		) {
			return undefined;
		}

		const sourceErrors =
			Array.isArray(testResult.errors) && testResult.errors.length > 0
				? testResult.errors
				: testResult.error !== undefined
					? [testResult.error]
					: [];

		const failures: AssertionFailure[] = [];
		for (const error of sourceErrors) {
			const failure: AssertionFailure = {};
			if (error.message !== undefined) {
				failure.message = stripAnsi(error.message);
			}
			if (error.stack !== undefined) {
				failure.trace = stripAnsi(error.stack);
			}
			if (Object.keys(failure).length > 0) {
				failures.push(failure);
			}
		}

		return failures.length > 0 ? failures : undefined;
	}

	/**
	 * Count the descendants of `suite`, excluding `suite` itself. Suites with an
	 * empty title (such as an unnamed project) are skipped but their children
	 * are still counted, so the result matches the hierarchy reported in
	 * `tests[].suite`. A file run by several projects is counted once per
	 * project.
	 *
	 * @see [CTRF §8.8: Suites](https://github.com/ctrf-io/ctrf/blob/main/spec/ctrf.md#88-suites)
	 */
	countSuites(suite: Suite): number {
		let count = 0;

		for (const childSuite of suite.suites) {
			if (childSuite.title !== "") {
				count += 1;
			}
			count += this.countSuites(childSuite);
		}

		return count;
	}

	writeReportToFile(data: CTRFReport): void {
		const filePath = path.join(
			this.reporterConfigOptions.outputDir ?? this.defaultOutputDir,
			this.reporterConfigOptions.outputFile ?? this.defaultOutputFile,
		);
		const str = JSON.stringify(data, null, 2);
		try {
			fs.writeFileSync(filePath, `${str}\n`);
			console.log(
				`${this.reporterName}: successfully written ctrf json to %s/%s`,
				this.reporterConfigOptions.outputDir,
				this.reporterConfigOptions.outputFile,
			);
		} catch (error) {
			console.error(`Error writing ctrf json report:, ${String(error)}`);
		}
	}

	processStep(test: Test, step: TestStep): void {
		if (step.category === "test.step") {
			const stepStatus =
				step.error === undefined
					? this.mapPlaywrightStatusToCtrf("passed")
					: this.mapPlaywrightStatusToCtrf("failed");
			const currentStep = {
				name: step.title,
				status: stepStatus,
			};
			test.steps?.push(currentStep);
		}

		const childSteps = step.steps;

		if (childSteps.length > 0) {
			childSteps.forEach((cStep) => {
				this.processStep(test, cStep);
			});
		}
	}

	/**
	 * Filter attachments to include in CTRF output.
	 *
	 * Excludes:
	 * - Attachments without a file path (body-only attachments)
	 * - CTRF runtime message attachments (internal transport artifacts)
	 *
	 * Runtime messages exist only to transmit data from test → reporter and
	 * are not user-facing attachments.
	 */
	filterValidAttachments(attachments: TestResult["attachments"]): Attachment[] {
		return attachments
			.filter((attachment) => {
				if (attachment.path === undefined) {
					return false;
				}
				if (attachment.contentType === CTRF_RUNTIME_MESSAGE_CONTENT_TYPE) {
					return false;
				}
				return true;
			})
			.map((attachment) => ({
				attachmentId: crypto.randomUUID(),
				name: attachment.name,
				contentType: attachment.contentType,
				path: attachment.path ?? "",
			}));
	}
}

export default GenerateCtrfReport;
