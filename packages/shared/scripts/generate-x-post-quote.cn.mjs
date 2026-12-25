import * as NodeFS from "node:fs";

import { createXPostExtractor } from "../src/xPostQuote.cn.ts";

const output = new URL("../src/xPostQuoteScript.generated.cn.ts", import.meta.url);
const source = `(${createXPostExtractor.toString()})()`;
const escaped = source.replace(/\\|`|\$\{/g, (token) => `\\${token}`);
const generated = [
  "// 由共享包的 generate:x-post-quote 生成。修改 xPostQuote.cn.ts 后重新生成。",
  `export const X_POST_QUOTE_EXTRACTOR_SCRIPT: string = \`${escaped}\`;`,
  "",
].join("\n");

if (process.argv.includes("--check")) {
  if (NodeFS.readFileSync(output, "utf8") !== generated) {
    throw new Error(
      "X 提取脚本与共享源码不同步。请运行 vp run --filter @t3tools/shared generate:x-post-quote",
    );
  }
} else {
  NodeFS.writeFileSync(output, generated);
}
