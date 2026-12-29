export default {
	preset: "ts-jest",
	testEnvironment: "node",
	extensionsToTreatAsEsm: [".ts"],
	moduleNameMapper: {
		"^(\\.{1,2}/.*)\\.js$": "$1",
		"\\.css\\?inline$": "<rootDir>/tests/__mocks__/css-inline.js",
		"^earcut$": "<rootDir>/tests/__mocks__/earcut.js",
		"^@shotstack/shotstack-studio/schema$": "<rootDir>/dist/schema/index.cjs",
		"^@core/(.*)$": "<rootDir>/src/core/$1",
		"^@canvas/(.*)$": "<rootDir>/src/components/canvas/$1",
		"^@timeline/(.*)$": "<rootDir>/src/components/timeline/$1",
		"^@shared/(.*)$": "<rootDir>/src/core/shared/$1",
		"^@schemas$": "<rootDir>/src/core/schemas/index.ts",
		"^@schemas/(.*)$": "<rootDir>/src/core/schemas/$1",
		"^@timing/(.*)$": "<rootDir>/src/core/timing/$1",
		"^@layouts/(.*)$": "<rootDir>/src/core/layouts/$1",
		"^@animations/(.*)$": "<rootDir>/src/core/animations/$1",
		"^@events/(.*)$": "<rootDir>/src/core/events/$1",
		"^@inputs/(.*)$": "<rootDir>/src/core/inputs/$1",
		"^@loaders/(.*)$": "<rootDir>/src/core/loaders/$1",
		"^@export/(.*)$": "<rootDir>/src/core/export/$1",
		"^@styles/(.*)$": "<rootDir>/src/styles/$1",
		"^@templates/(.*)$": "<rootDir>/src/templates/$1"
	},
	setupFiles: ["<rootDir>/tests/setup-browser-apis.js"],
	testPathIgnorePatterns: ["/node_modules/", "/dist/"],
	transform: {
		"^.+\\.tsx?$": [
			"ts-jest",
			{
				useESM: true,
				tsconfig: "tsconfig.test.json"
			}
		]
	},
	collectCoverageFrom: ["src/**/*.ts", "!src/**/*.d.ts", "!src/**/index.ts", "!src/styles/**"],
	coverageDirectory: "coverage",
	coverageReporters: ["text", "text-summary", "lcov"],
	coverageThreshold: {
		global: {
			branches: 20,
			functions: 25,
			lines: 25,
			statements: 25
		}
	}
};
