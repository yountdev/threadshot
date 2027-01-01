// Verifies that worker-configuration.d.ts and src/cloudflare.d.ts have no
// unresolved ambient runtime types hidden by `skipLibCheck: true` in tsconfig.
import path from "node:path";
import process from "node:process";
import ts from "typescript";

const root = process.cwd();
const targets = ["worker-configuration.d.ts", "src/cloudflare.d.ts"].map((file) =>
  path.resolve(root, file)
);

const configPath = path.resolve(root, "tsconfig.json");
const readResult = ts.readConfigFile(configPath, ts.sys.readFile);
if (readResult.error) {
  console.error(ts.flattenDiagnosticMessageText(readResult.error.messageText, "\n"));
  process.exit(1);
}

const parsed = ts.parseJsonConfigFileContent(readResult.config, ts.sys, root);
const options = {
  ...parsed.options,
  noEmit: true,
  skipLibCheck: false,
  types: [],
};

const program = ts.createProgram(targets, options);
const diagnostics = targets.flatMap((file) => {
  const sourceFile = program.getSourceFile(file);
  if (!sourceFile) {
    console.error(`Missing declaration file: ${path.relative(root, file)}`);
    process.exit(1);
  }
  return ts.getPreEmitDiagnostics(program, sourceFile);
});

if (diagnostics.length > 0) {
  /** @type {ts.FormatDiagnosticsHost} */
  const host = {
    getCurrentDirectory: () => root,
    getCanonicalFileName: (fileName) => fileName,
    getNewLine: () => "\n",
  };
  console.error(ts.formatDiagnosticsWithColorAndContext(diagnostics, host));
  process.exit(1);
}

console.log(
  `Cloudflare declaration check passed (${targets.map((file) => path.relative(root, file)).join(", ")}).`
);
