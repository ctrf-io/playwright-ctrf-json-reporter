import assert from "node:assert/strict";
/**
 * Unit tests for GenerateCtrfReport deep merge functionality
 */

import GenerateCtrfReport from "./generate-report";
import type {
	FullConfig,
	Suite,
	TestCase,
	TestError,
	TestResult,
	WorkerInfo,
} from "@playwright/test/reporter";
import { CURRENT_SPEC_VERSION, validateStrict } from "ctrf";

const fakeSuite = (
	title: string,
	type: Suite["type"],
	suites: Suite[] = [],
	tests: TestCase[] = [],
): Suite => {
	const suite = {
		title,
		type,
		suites,
		tests,
		allTests: (): TestCase[] => [
			...tests,
			...suites.flatMap((child) => child.allTests()),
		],
	} as unknown as Suite;
	return suite;
};

const fakeConfig = { version: "1.63.0" } as unknown as FullConfig;

const fakeTest = (): TestCase => ({ results: [] }) as unknown as TestCase;

const interruptedResult = (
	overrides: Record<string, unknown> = {},
): TestResult =>
	({
		retry: 0,
		duration: 100,
		status: "interrupted",
		startTime: new Date("2026-10-05T00:00:00.000Z"),
		error: undefined,
		attachments: [],
		steps: [],
		stdout: [],
		stderr: [],
		...overrides,
	}) as unknown as TestResult;

const fakeTestCase = (
	results: TestResult[],
	expectedStatus: TestCase["expectedStatus"] = "passed",
	parent?: Suite,
): TestCase =>
	({
		id: "interrupted-test-id",
		title: "is interrupted",
		annotations: [],
		tags: [],
		expectedStatus,
		location: { file: "interrupted.spec.ts", line: 1, column: 1 },
		parent,
		results,
	}) as unknown as TestCase;

const fakeAnnotatedTestCase = (): TestCase => {
	const annotations = [{ type: "issue", description: "CTR-101" }];
	const result = {
		retry: 0,
		duration: 120,
		status: "passed",
		startTime: new Date("2026-10-05T00:00:00.000Z"),
		attachments: [],
		steps: [],
		stdout: [],
		stderr: [],
	} as unknown as TestResult;

	return {
		id: "0b9f6a1c2d3e4f5a6b7c-chromium",
		title: "includes an annotation",
		annotations,
		tags: [],
		expectedStatus: "passed",
		location: { file: "annotations.spec.ts", line: 1, column: 1 },
		parent: undefined,
		results: [result],
	} as unknown as TestCase;
};

describe("GenerateCtrfReport", () => {
	describe("CTRF conformance", () => {
		it("emits and validates against the current CTRF specification", () => {
			const reporter = new GenerateCtrfReport();

			expect(reporter.ctrfReport.specVersion).toBe(CURRENT_SPEC_VERSION);
			expect(() =>
				validateStrict(reporter.ctrfReport, {
					specVersion: CURRENT_SPEC_VERSION,
				}),
			).not.toThrow();
		});

		it("emits suite hierarchy as an ordered array", () => {
			const root = { title: "", parent: undefined } as unknown as Suite;
			const file = {
				title: "sample.spec.ts",
				parent: root,
			} as unknown as Suite;
			const describeSuite = {
				title: "checkout",
				parent: file,
			} as unknown as Suite;
			const test = { parent: describeSuite } as unknown as TestCase;

			const reporter = new GenerateCtrfReport();

			expect(reporter.buildSuitePath(test)).toEqual([
				"sample.spec.ts",
				"checkout",
			]);
		});

		it("emits buildNumber as an integer", () => {
			const reporter = new GenerateCtrfReport({ buildNumber: 100 });

			reporter.setEnvironmentDetails(reporter.reporterConfigOptions);
			reporter.ctrfReport.results.environment = reporter.ctrfEnvironment;

			expect(reporter.ctrfEnvironment.buildNumber).toBe(100);
			expect(() =>
				validateStrict(reporter.ctrfReport, {
					specVersion: CURRENT_SPEC_VERSION,
				}),
			).not.toThrow();
		});
	});

	describe("countSuites", () => {
		let reporter: GenerateCtrfReport;

		beforeEach(() => {
			reporter = new GenerateCtrfReport();
		});

		it("returns 0 for a root suite with no children", () => {
			expect(reporter.countSuites(fakeSuite("", "root"))).toBe(0);
		});

		it("counts nested describe blocks and the file that contains them", () => {
			const inner = fakeSuite("inner", "describe", [], [fakeTest()]);
			const outer = fakeSuite("outer", "describe", [inner]);
			const file = fakeSuite("sample.spec.ts", "file", [outer]);
			const root = fakeSuite("", "root", [file]);

			expect(reporter.countSuites(root)).toBe(3);
		});

		it("does not count the suite it is called on", () => {
			const describeSuite = fakeSuite("outer", "describe");
			const root = fakeSuite("", "root", [describeSuite]);

			expect(reporter.countSuites(root)).toBe(1);
			expect(reporter.countSuites(describeSuite)).toBe(0);
		});

		it("does not count suites with an empty title", () => {
			const project = fakeSuite("", "project", [
				fakeSuite("sample.spec.ts", "file"),
			]);
			const root = fakeSuite("", "root", [project]);

			expect(reporter.countSuites(root)).toBe(1);
		});

		it("counts a suite once per project that runs it", () => {
			const projects = ["chromium", "firefox"].map((name) =>
				fakeSuite(name, "project", [fakeSuite("sample.spec.ts", "file")]),
			);
			const root = fakeSuite("", "root", projects);

			expect(reporter.countSuites(root)).toBe(4);
		});
	});

	describe("onEnd summary.suites", () => {
		it("reports the number of suites in the run", () => {
			const reporter = new GenerateCtrfReport();
			const inner = fakeSuite("inner", "describe", [], [fakeTest()]);
			const outer = fakeSuite("outer", "describe", [inner]);
			const file = fakeSuite("sample.spec.ts", "file", [outer]);
			const root = fakeSuite("", "root", [file]);

			reporter.onBegin(fakeConfig, root);
			reporter.onEnd();

			expect(reporter.ctrfReport.results.summary.suites).toBe(3);
		});
	});

	describe("tool.version", () => {
		it("reports the Playwright version", () => {
			const reporter = new GenerateCtrfReport();

			reporter.onBegin(fakeConfig, fakeSuite("", "root"));

			expect(reporter.ctrfReport.results.tool).toEqual({
				name: "playwright",
				version: "1.63.0",
			});
		});
	});

	describe("summary.duration", () => {
		afterEach(() => {
			vi.useRealTimers();
		});

		it("reports the run duration as stop minus start", () => {
			vi.useFakeTimers({ now: 1_790_000_000_000 });
			const reporter = new GenerateCtrfReport();

			reporter.onBegin(fakeConfig, fakeSuite("", "root"));
			vi.advanceTimersByTime(1234);
			reporter.onEnd();

			const { summary } = reporter.ctrfReport.results;
			expect(summary.duration).toBe(1234);
			expect(summary.stop - summary.start).toBe(1234);
		});

		it("omits duration when the run never began", () => {
			const reporter = new GenerateCtrfReport();

			reporter.onEnd();

			expect(reporter.ctrfReport.results.summary.duration).toBeUndefined();
		});
	});

	describe("test timestamps", () => {
		it("should express start and stop as Unix epoch milliseconds", () => {
			const reporter = new GenerateCtrfReport();
			const startTime = new Date("2026-09-29T16:10:04.789Z");
			const duration = 4321;

			expect(reporter.updateStart(startTime)).toBe(startTime.getTime());
			expect(reporter.calculateStopTime(startTime, duration)).toBe(
				startTime.getTime() + duration,
			);
		});
	});

	describe("runId", () => {
		it("is omitted by default", () => {
			const reporter = new GenerateCtrfReport();

			expect(reporter.ctrfReport).not.toHaveProperty("runId");
		});

		it("is emitted when configured", () => {
			const reporter = new GenerateCtrfReport({ runId: "12345-1" });

			expect(reporter.ctrfReport.runId).toBe("12345-1");
			expect(() =>
				validateStrict(reporter.ctrfReport, {
					specVersion: CURRENT_SPEC_VERSION,
				}),
			).not.toThrow();
		});

		it("is omitted when configured as an empty string", () => {
			const reporter = new GenerateCtrfReport({ runId: "" });

			expect(reporter.ctrfReport).not.toHaveProperty("runId");
		});
	});

	describe("testId", () => {
		it("uses Playwright's test case id", () => {
			const reporter = new GenerateCtrfReport();
			const testCase = fakeAnnotatedTestCase();

			reporter.processTest(testCase);

			expect(reporter.ctrfReport.results.tests[0]?.testId).toBe(testCase.id);
		});

		it("is emitted in minimal reports", () => {
			const reporter = new GenerateCtrfReport({ minimal: true });
			const testCase = fakeAnnotatedTestCase();

			reporter.processTest(testCase);

			expect(reporter.ctrfReport.results.tests[0]).toEqual({
				testId: testCase.id,
				executionId: expect.any(String),
				attemptId: expect.any(String),
				name: testCase.title,
				status: "passed",
				duration: 120,
			});
		});

		it("does not emit the legacy id", () => {
			const reporter = new GenerateCtrfReport();

			reporter.processTest(fakeAnnotatedTestCase());

			expect(reporter.ctrfReport.results.tests[0]).not.toHaveProperty("id");
		});
	});

	describe("interrupted results", () => {
		it("maps an interrupted final result to the other status", () => {
			const reporter = new GenerateCtrfReport();

			reporter.processTest(fakeTestCase([interruptedResult()]));

			expect(reporter.ctrfReport.results.tests[0]?.status).toBe("other");
		});

		it("counts an interrupted test under summary.other, not summary.failed", () => {
			const reporter = new GenerateCtrfReport();

			reporter.processTest(fakeTestCase([interruptedResult()]));

			const { summary } = reporter.ctrfReport.results;
			expect(summary.tests).toBe(1);
			expect(summary.other).toBe(1);
			expect(summary.failed).toBe(0);
		});

		it("counts a genuine failure and an interrupted test separately in the same run", () => {
			const reporter = new GenerateCtrfReport();

			reporter.processTest(
				fakeTestCase([
					interruptedResult({
						status: "failed",
						error: { message: "boom", stack: "Error: boom", snippet: "s" },
					}),
				]),
			);
			reporter.processTest(fakeTestCase([interruptedResult()]));

			const { summary, tests } = reporter.ctrfReport.results;
			expect(summary.tests).toBe(2);
			expect(summary.failed).toBe(1);
			expect(summary.other).toBe(1);
			expect(summary.passed).toBe(0);

			const failedTest = tests.find((test) => test.status === "failed");
			const interruptedTest = tests.find((test) => test.status === "other");
			expect(failedTest?.message).toBe("boom");
			expect(failedTest?.rawStatus).toBe("failed");
			expect(interruptedTest?.rawStatus).toBe("interrupted");
			expect(interruptedTest?.message).toBeUndefined();
		});

		it("preserves the interrupted rawStatus while mapping status to other", () => {
			const reporter = new GenerateCtrfReport();

			reporter.processTest(fakeTestCase([interruptedResult()]));

			const test = reporter.ctrfReport.results.tests[0];
			expect(test?.rawStatus).toBe("interrupted");
			expect(test?.status).toBe("other");
		});

		it("omits failure details for an interrupted result without an error", () => {
			const reporter = new GenerateCtrfReport();

			reporter.processTest(
				fakeTestCase([interruptedResult({ error: undefined })]),
			);

			const test = reporter.ctrfReport.results.tests[0];
			expect(test?.message).toBeUndefined();
			expect(test?.trace).toBeUndefined();
			expect(test?.snippet).toBeUndefined();

			const serialized = JSON.parse(JSON.stringify(test));
			expect("message" in serialized).toBe(false);
			expect("trace" in serialized).toBe(false);
			expect("snippet" in serialized).toBe(false);
			expect(serialized.status).toBe("other");
		});

		it("keeps failure details for an interrupted result that carries an error", () => {
			const reporter = new GenerateCtrfReport();

			reporter.processTest(
				fakeTestCase([
					interruptedResult({
						error: {
							message: "interrupted",
							stack: "Error: interrupted",
							snippet: "snippet",
						},
					}),
				]),
			);

			const test = reporter.ctrfReport.results.tests[0];
			expect(test?.message).toBe("interrupted");
			expect(test?.trace).toBe("Error: interrupted");
			expect(test?.snippet).toBe("snippet");
			expect(test?.status).toBe("other");
		});

		it("maps an earlier interrupted attempt to other without affecting the final failed status", () => {
			const reporter = new GenerateCtrfReport();

			reporter.processTest(
				fakeTestCase([
					interruptedResult({ retry: 0 }),
					interruptedResult({ retry: 1, status: "failed" }),
				]),
			);

			const test = reporter.ctrfReport.results.tests[0];
			expect(test?.retryAttempts?.[0]?.status).toBe("other");
			expect(test?.status).toBe("failed");
			expect(test?.flaky).toBe(false);
		});

		it("maps an interrupted final result to other when the test was expected to fail", () => {
			const reporter = new GenerateCtrfReport();

			reporter.processTest(fakeTestCase([interruptedResult()], "failed"));

			expect(reporter.ctrfReport.results.tests[0]?.status).toBe("other");
		});

		it("emits a valid report for a run containing an interrupted test", () => {
			const file = fakeSuite("sample.spec.ts", "file");
			const testCase = fakeTestCase([interruptedResult()], "passed", file);
			file.tests.push(testCase);
			const root = fakeSuite("", "root", [file]);
			const reporter = new GenerateCtrfReport();

			reporter.onBegin(fakeConfig, root);
			reporter.onEnd();

			expect(() =>
				validateStrict(reporter.ctrfReport, {
					specVersion: CURRENT_SPEC_VERSION,
				}),
			).not.toThrow();
			expect(reporter.ctrfReport.results.tests[0]?.status).toBe("other");
		});

		it("maps an interrupted final result to other in minimal reports", () => {
			const reporter = new GenerateCtrfReport({ minimal: true });

			reporter.processTest(fakeTestCase([interruptedResult()]));

			expect(reporter.ctrfReport.results.tests[0]?.status).toBe("other");
		});
	});

	describe("threadId", () => {
		const retriedTest = () =>
			fakeTestCase(
				[
					interruptedResult({
						retry: 0,
						status: "failed",
						parallelIndex: 0,
						workerIndex: 0,
					}),
					interruptedResult({
						retry: 1,
						status: "failed",
						parallelIndex: 1,
						workerIndex: 1,
					}),
					interruptedResult({
						retry: 2,
						status: "passed",
						parallelIndex: 0,
						workerIndex: 2,
					}),
				],
				"passed",
				fakeSuite("sample.spec.ts", "file"),
			);

		it("names the worker of the final attempt and of each earlier attempt", () => {
			const reporter = new GenerateCtrfReport();

			// Playwright starts a new worker after a failure (new workerIndex),
			// which takes the slot (parallelIndex) of the one it replaces: worker 2
			// runs in slot 0 after worker 0 failed there.
			reporter.processTest(retriedTest());

			const test = reporter.ctrfReport.results.tests[0];
			expect(test?.threadId).toBe("worker-2");
			expect(test?.retryAttempts?.map((attempt) => attempt.threadId)).toEqual([
				"worker-0",
				"worker-1",
			]);
			expect(() =>
				validateStrict(reporter.ctrfReport, {
					specVersion: CURRENT_SPEC_VERSION,
				}),
			).not.toThrow();
		});

		it("starts with the Playwright shard, so merged shards do not collide", () => {
			const reporter = new GenerateCtrfReport();

			reporter.onBegin(
				{ ...fakeConfig, shard: { current: 2, total: 4 } },
				fakeSuite("", "root"),
			);
			reporter.processTest(retriedTest());

			const test = reporter.ctrfReport.results.tests[0];
			expect(test?.threadId).toBe("2-of-4/worker-2");
			expect(test?.retryAttempts?.map((attempt) => attempt.threadId)).toEqual([
				"2-of-4/worker-0",
				"2-of-4/worker-1",
			]);
		});

		it("starts with the configured shardId when one is set", () => {
			const reporter = new GenerateCtrfReport({ shardId: "firefox" });

			reporter.onBegin(
				{ ...fakeConfig, shard: { current: 2, total: 4 } },
				fakeSuite("", "root"),
			);
			reporter.processTest(retriedTest());

			expect(reporter.ctrfReport.results.tests[0]?.threadId).toBe(
				"firefox/worker-2",
			);
		});

		it("is omitted for a result that never ran in a worker", () => {
			const reporter = new GenerateCtrfReport();

			reporter.processTest(
				fakeTestCase([
					interruptedResult({ parallelIndex: -1, workerIndex: -1 }),
				]),
			);

			expect(reporter.ctrfReport.results.tests[0]?.threadId).toBeUndefined();
		});

		it("is not emitted in minimal reports", () => {
			const reporter = new GenerateCtrfReport({ minimal: true });

			reporter.processTest(
				fakeTestCase([interruptedResult({ parallelIndex: 0, workerIndex: 0 })]),
			);

			expect(reporter.ctrfReport.results.tests[0]?.threadId).toBeUndefined();
		});
	});

	describe("annotations", () => {
		it("omits annotations by default", () => {
			const reporter = new GenerateCtrfReport();
			const testCase = fakeAnnotatedTestCase();

			reporter.processTest(testCase);

			expect(reporter.ctrfReport.results.tests[0]?.extra).toBeUndefined();
		});

		it("omits annotations when disabled", () => {
			const reporter = new GenerateCtrfReport({ annotations: false });
			const testCase = fakeAnnotatedTestCase();

			reporter.processTest(testCase);

			expect(reporter.ctrfReport.results.tests[0]?.extra).toBeUndefined();
		});

		it("includes annotations when enabled", () => {
			const reporter = new GenerateCtrfReport({ annotations: true });
			const testCase = fakeAnnotatedTestCase();

			reporter.processTest(testCase);

			expect(reporter.ctrfReport.results.tests[0]?.extra).toEqual({
				annotations: testCase.annotations,
			});
		});
	});

	describe("description", () => {
		const describedTestCase = (
			annotations: TestCase["annotations"],
		): TestCase => ({ ...fakeAnnotatedTestCase(), annotations }) as TestCase;

		const descriptionOf = (
			annotations: TestCase["annotations"],
			options = {},
		): string | undefined => {
			const reporter = new GenerateCtrfReport(options);
			reporter.processTest(describedTestCase(annotations));
			return reporter.ctrfReport.results.tests[0]?.description;
		};

		it("comes from the description annotation, without the annotations option", () => {
			expect(
				descriptionOf([
					{ type: "issue", description: "CTR-101" },
					{ type: "description", description: "Checks the login form" },
					{ type: "slow", description: "Known to be slow" },
				]),
			).toBe("Checks the login form");
		});

		it("uses the last one, so a test overrides its describe block", () => {
			expect(
				descriptionOf([
					{ type: "description", description: "From the describe block" },
					{ type: "description", description: "From the test" },
				]),
			).toBe("From the test");
		});

		it("ignores description annotations without text", () => {
			expect(
				descriptionOf([
					{ type: "description", description: "Has text" },
					{ type: "description", description: "  " },
					{ type: "description" },
				]),
			).toBe("Has text");
		});

		it("is omitted when there is no description annotation", () => {
			expect(
				descriptionOf([{ type: "issue", description: "CTR-101" }]),
			).toBeUndefined();
		});

		it("is omitted from minimal reports", () => {
			expect(
				descriptionOf([{ type: "description", description: "Not emitted" }], {
					minimal: true,
				}),
			).toBeUndefined();
		});
	});

	describe("deepMerge", () => {
		let reporter: GenerateCtrfReport;

		beforeEach(() => {
			reporter = new GenerateCtrfReport();
		});

		it("should concatenate arrays", () => {
			const target = { tags: ["smoke"] };
			const source = { tags: ["e2e"] };
			// @ts-expect-error - accessing private method for testing
			const result = reporter.deepMerge(target, source);
			expect(result).toEqual({ tags: ["smoke", "e2e"] });
		});

		it("should concatenate arrays from empty target", () => {
			const target = {};
			const source = { tags: ["smoke"] };
			// @ts-expect-error - accessing private method for testing
			const result = reporter.deepMerge(target, source);
			expect(result).toEqual({ tags: ["smoke"] });
		});

		it("should merge objects deeply", () => {
			const target = { build: { id: "123" } };
			const source = { build: { branch: "main" } };
			// @ts-expect-error - accessing private method for testing
			const result = reporter.deepMerge(target, source);
			expect(result).toEqual({ build: { id: "123", branch: "main" } });
		});

		it("should merge nested objects deeply", () => {
			const target = { meta: { build: { id: "123" } } };
			const source = { meta: { build: { url: "https://..." } } };
			// @ts-expect-error - accessing private method for testing
			const result = reporter.deepMerge(target, source);
			expect(result).toEqual({
				meta: { build: { id: "123", url: "https://..." } },
			});
		});

		it("should overwrite primitives", () => {
			const target = { owner: "platform-team" };
			const source = { owner: "checkout-team" };
			// @ts-expect-error - accessing private method for testing
			const result = reporter.deepMerge(target, source);
			expect(result).toEqual({ owner: "checkout-team" });
		});

		it("should preserve non-overlapping keys", () => {
			const target = { owner: "platform-team", priority: "P1" };
			const source = { retries: 3 };
			// @ts-expect-error - accessing private method for testing
			const result = reporter.deepMerge(target, source);
			expect(result).toEqual({
				owner: "platform-team",
				priority: "P1",
				retries: 3,
			});
		});

		it("should handle complex nested structures", () => {
			const target = {
				tags: ["smoke"],
				build: { id: "123", metadata: { author: "alice" } },
				retries: 1,
			};
			const source = {
				tags: ["e2e", "regression"],
				build: { branch: "main", metadata: { timestamp: "2026-02-06" } },
				retries: 2,
				owner: "platform",
			};
			// @ts-expect-error - accessing private method for testing
			const result = reporter.deepMerge(target, source);
			expect(result).toEqual({
				tags: ["smoke", "e2e", "regression"],
				build: {
					id: "123",
					branch: "main",
					metadata: { author: "alice", timestamp: "2026-02-06" },
				},
				retries: 2,
				owner: "platform",
			});
		});

		it("should replace object with primitive", () => {
			const target = { config: { timeout: 5000 } };
			const source = { config: "default" };
			// @ts-expect-error - accessing private method for testing
			const result = reporter.deepMerge(target, source);
			expect(result).toEqual({ config: "default" });
		});

		it("should replace primitive with object", () => {
			const target = { config: "default" };
			const source = { config: { timeout: 5000 } };
			// @ts-expect-error - accessing private method for testing
			const result = reporter.deepMerge(target, source);
			expect(result).toEqual({ config: { timeout: 5000 } });
		});

		it("should replace primitive with array", () => {
			const target = { tags: "smoke" };
			const source = { tags: ["e2e"] };
			// @ts-expect-error - accessing private method for testing
			const result = reporter.deepMerge(target, source);
			expect(result).toEqual({ tags: ["e2e"] });
		});

		it("should handle null values", () => {
			const target = { value: null };
			const source = { value: "something" };
			// @ts-expect-error - accessing private method for testing
			const result = reporter.deepMerge(target, source);
			expect(result).toEqual({ value: "something" });
		});

		it("should handle empty objects", () => {
			const target = {};
			const source = { owner: "platform" };
			// @ts-expect-error - accessing private method for testing
			const result = reporter.deepMerge(target, source);
			expect(result).toEqual({ owner: "platform" });
		});

		it("should not mutate original objects", () => {
			const target = { tags: ["smoke"], build: { id: "123" } };
			const source = { tags: ["e2e"], build: { branch: "main" } };
			// @ts-expect-error - accessing private method for testing
			reporter.deepMerge(target, source);
			expect(target).toEqual({ tags: ["smoke"], build: { id: "123" } });
			expect(source).toEqual({ tags: ["e2e"], build: { branch: "main" } });
		});
	});
});

describe("onError global errors", () => {
	const globalError = (overrides: Partial<TestError> = {}): TestError => ({
		message: "global setup failed",
		stack:
			"Error: global setup failed\n    at globalSetup (global-setup.ts:12:11)",
		location: { file: "global-setup.ts", line: 12, column: 11 },
		...overrides,
	});

	it("leaves results.extra undefined when there are no global errors", () => {
		const reporter = new GenerateCtrfReport();
		reporter.onEnd();
		expect(reporter.ctrfReport.results.extra).toBeUndefined();
	});

	it("records a global error under results.extra.errors", () => {
		const reporter = new GenerateCtrfReport();
		reporter.onError(globalError());
		reporter.onEnd();
		expect(reporter.ctrfReport.results.extra).toEqual({
			errors: [
				{
					message: "global setup failed",
					stack:
						"Error: global setup failed\n    at globalSetup (global-setup.ts:12:11)",
					location: { file: "global-setup.ts", line: 12, column: 11 },
				},
			],
		});
	});

	it("keeps every global error in order and records the worker index", () => {
		const reporter = new GenerateCtrfReport();
		reporter.onError(globalError({ message: "first" }));
		reporter.onError(globalError({ message: "second" }), {
			workerIndex: 3,
		} as WorkerInfo);
		reporter.onEnd();
		const errors = (
			reporter.ctrfReport.results.extra as { errors: Record<string, unknown>[] }
		).errors;
		expect(errors.map((e) => e.message)).toEqual(["first", "second"]);
		expect(errors[0].workerIndex).toBeUndefined();
		expect(errors[1].workerIndex).toBe(3);
	});

	it("omits absent fields instead of emitting undefined", () => {
		const reporter = new GenerateCtrfReport();
		reporter.onError(
			globalError({
				stack: undefined,
				location: undefined,
				snippet: undefined,
				value: undefined,
			}),
		);
		reporter.onEnd();
		const errors = (
			reporter.ctrfReport.results.extra as { errors: Record<string, unknown>[] }
		).errors;
		expect(Object.keys(errors[0])).toEqual(["message"]);
	});

	it("preserves an existing results.extra value", () => {
		const reporter = new GenerateCtrfReport();
		reporter.ctrfReport.results.extra = { build: { id: "abc" } };
		reporter.onError(globalError());
		reporter.onEnd();
		expect(reporter.ctrfReport.results.extra).toMatchObject({
			build: { id: "abc" },
		});
		expect(
			(reporter.ctrfReport.results.extra as { errors: unknown[] }).errors,
		).toHaveLength(1);
	});

	it("includes a primitive value when one was thrown", () => {
		const reporter = new GenerateCtrfReport();
		reporter.onError(globalError({ value: "boom" }));
		reporter.onEnd();
		const errors = (
			reporter.ctrfReport.results.extra as { errors: Record<string, unknown>[] }
		).errors;
		expect(errors[0].value).toBe("boom");
	});

	it("omits a non-primitive value", () => {
		const reporter = new GenerateCtrfReport();
		reporter.onError(
			globalError({ value: { nested: true } as unknown as string }),
		);
		reporter.onEnd();
		const errors = (
			reporter.ctrfReport.results.extra as { errors: Record<string, unknown>[] }
		).errors;
		expect(Object.keys(errors[0])).not.toContain("value");
	});

	it("strips ANSI escape sequences from error text", () => {
		const reporter = new GenerateCtrfReport();
		reporter.onError(
			globalError({
				message: "\u001b[31mglobal setup failed\u001b[39m",
				stack: "Error: \u001b[1;31mglobal setup failed\u001b[0m\n    at setup",
				snippet: "\u001b[90m 1 |\u001b[39m throw \u001b[38;5;204mboom\u001b[0m",
				value: "\u001b[33mboom\u001b[39m",
			}),
		);
		reporter.onEnd();
		const errors = (
			reporter.ctrfReport.results.extra as { errors: Record<string, unknown>[] }
		).errors;
		expect(errors[0]).toMatchObject({
			message: "global setup failed",
			stack: "Error: global setup failed\n    at setup",
			snippet: " 1 | throw boom",
			value: "boom",
		});
	});

	it("omits message when the error carries none", () => {
		const reporter = new GenerateCtrfReport();
		reporter.onError(
			globalError({
				message: undefined,
				stack: undefined,
				location: undefined,
				snippet: undefined,
				value: undefined,
			}),
		);
		reporter.onEnd();
		const errors = (
			reporter.ctrfReport.results.extra as { errors: Record<string, unknown>[] }
		).errors;
		// `toStrictEqual` rather than `toEqual`: the latter treats a key whose
		// value is `undefined` as absent, which would let an
		// `{ message: undefined }` regression pass unnoticed.
		expect(errors[0]).toStrictEqual({});
		expect(Object.keys(errors[0] ?? {})).toEqual([]);
	});
});

describe("buildNumber configuration", () => {
	for (const [buildNumber, expected, warningCount] of [
		[0, 0, 0],
		[-1, -1, 0],
		[100, 100, 0],
		[Number.MAX_SAFE_INTEGER + 1, Number.MAX_SAFE_INTEGER + 1, 0],
		[undefined, undefined, 0],
		[1.5, undefined, 1],
		[NaN, undefined, 1],
		[Infinity, undefined, 1],
		[-Infinity, undefined, 1],
	] as const) {
		it(`serializes ${String(buildNumber)} with ${warningCount} warning(s)`, () => {
			const warn = console.warn;
			const warnings: unknown[] = [];
			console.warn = (message) => warnings.push(message);
			try {
				const reporter = new GenerateCtrfReport({ buildNumber });
				reporter.onBegin(fakeConfig, fakeSuite("", "root"));
				const report = JSON.parse(JSON.stringify(reporter.ctrfReport));
				assert.equal(report.results.environment?.buildNumber, expected);
				assert.equal(
					Object.hasOwn(report.results.environment ?? {}, "buildNumber"),
					expected !== undefined,
				);
				assert.equal(warnings.length, warningCount);
				if (warningCount)
					assert.equal(
						warnings[0],
						"[CTRF] buildNumber must be a finite integer; omitting invalid value.",
					);
				assert.doesNotThrow(() => validateStrict(report));
			} finally {
				console.warn = warn;
			}
		});
	}
});

describe("assertionFailures (CTRF 0.3.0)", () => {
	const makeResult = (overrides: Partial<TestResult>): TestResult =>
		({
			status: "failed",
			retry: 0,
			workerIndex: 0,
			parallelIndex: 0,
			duration: 12,
			startTime: new Date("2026-10-17T12:00:00Z"),
			errors: [],
			attachments: [],
			steps: [],
			stdout: [],
			stderr: [],
			...overrides,
		}) as unknown as TestResult;

	const makeTestCase = (
		results: TestResult[],
		expectedStatus: TestCase["expectedStatus"] = "passed",
	): TestCase =>
		({
			id: "case-1",
			title: "assertion failures test",
			expectedStatus,
			location: { file: "/spec/a.spec.ts", line: 1, column: 1 },
			tags: [],
			annotations: [],
			parent: fakeSuite("suite", "a.spec.ts"),
			results,
		}) as unknown as TestCase;

	const reportFor = (
		testCase: TestCase,
		options?: ConstructorParameters<typeof GenerateCtrfReport>[0],
	) => {
		const reporter = new GenerateCtrfReport(options);
		reporter.processTest(testCase);
		const report = JSON.parse(JSON.stringify(reporter.ctrfReport));
		assert.doesNotThrow(() => validateStrict(report));
		return report.results.tests[0];
	};

	it("emits assertionFailures from single testResult.error when errors is empty", () => {
		const result = makeResult({
			error: {
				message: "\u001b[31mexpected 1 to equal 2\u001b[39m",
				stack:
					"Error: \u001b[31mexpected 1 to equal 2\u001b[39m\n    at a.spec.ts:5",
				snippet: "5 | expect(1).toBe(2)",
			},
			errors: [],
		});

		const test = reportFor(makeTestCase([result]));
		expect(test.assertionFailures).toStrictEqual([
			{
				message: "expected 1 to equal 2",
				trace: "Error: expected 1 to equal 2\n    at a.spec.ts:5",
			},
		]);
	});

	it("emits multiple assertionFailures from testResult.errors in order", () => {
		const result = makeResult({
			error: { message: "first", stack: "trace-1" },
			errors: [
				{ message: "first", stack: "trace-1" },
				{ message: "second", stack: "trace-2" },
			],
		});

		const test = reportFor(makeTestCase([result]));
		expect(test.assertionFailures).toStrictEqual([
			{ message: "first", trace: "trace-1" },
			{ message: "second", trace: "trace-2" },
		]);
	});

	it("omits empty TestError objects and omits assertionFailures when none remain", () => {
		const result = makeResult({
			error: {},
			errors: [{}, { message: undefined, stack: undefined }],
		});

		const test = reportFor(makeTestCase([result]));
		expect(Object.hasOwn(test, "assertionFailures")).toBe(false);
	});

	it("preserves partial entries containing only message or only trace", () => {
		const result = makeResult({
			errors: [{ message: "only message" }, { stack: "only trace" }],
		});

		const test = reportFor(makeTestCase([result]));
		expect(test.assertionFailures).toStrictEqual([
			{ message: "only message" },
			{ trace: "only trace" },
		]);
	});

	it("records assertionFailures on failed retryAttempts and omits them on passing final attempt", () => {
		const retry1 = makeResult({
			status: "failed",
			retry: 0,
			errors: [{ message: "retry-1 failure", stack: "trace-1" }],
		});
		const retry2 = makeResult({
			status: "timedOut",
			retry: 1,
			error: { message: "retry-2 timeout", stack: "trace-2" },
			errors: [],
		});
		const finalPass = makeResult({
			status: "passed",
			retry: 2,
			error: { message: "should be ignored" },
			errors: [{ message: "should be ignored" }],
		});

		const test = reportFor(makeTestCase([retry1, retry2, finalPass]));
		expect(test.status).toBe("passed");
		expect(test.flaky).toBe(true);
		expect(Object.hasOwn(test, "assertionFailures")).toBe(false);
		expect(test.retryAttempts[0].assertionFailures).toStrictEqual([
			{ message: "retry-1 failure", trace: "trace-1" },
		]);
		expect(test.retryAttempts[1].assertionFailures).toStrictEqual([
			{ message: "retry-2 timeout", trace: "trace-2" },
		]);
	});

	it("handles interrupted attempts and omits assertionFailures on skipped or minimal reports", () => {
		const interrupted = makeResult({
			status: "interrupted",
			errors: [{ message: "interrupted run" }],
		});
		expect(
			reportFor(makeTestCase([interrupted])).assertionFailures,
		).toStrictEqual([{ message: "interrupted run" }]);

		const skipped = makeResult({
			status: "skipped",
			errors: [{ message: "should not appear" }],
		});
		expect(
			Object.hasOwn(reportFor(makeTestCase([skipped])), "assertionFailures"),
		).toBe(false);

		const failed = makeResult({
			status: "failed",
			errors: [{ message: "failed in minimal" }],
		});
		expect(
			Object.hasOwn(
				reportFor(makeTestCase([failed]), { minimal: true }),
				"assertionFailures",
			),
		).toBe(false);
	});
});
