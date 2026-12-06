# Reading fidelity evaluation

This exercise compares answers delivered by Margent with passages in its import corpus. It covers passage explanations, book-wide questions and rewrites in English and Simplified Chinese. The reference observations are for the evaluator. Give the model only the question in each row.

## Run a model

Use a separate evaluation library with a blank reader profile. Select the provider and model in Settings. Import [On Liberty](../corpus/epub/mill-on-liberty.epub), the [ripgrep guide](../corpus/markdown/ripgrep-guide.md) and the [Vite environment guide](../corpus/markdown-sets/vite-docs/guide/env-and-mode.md). Record the Margent revision, provider, model ID, interface language and token budget. A run makes ordinary billable reading requests with the credentials configured in the application.

Start each question in a fresh conversation, without carrying an earlier answer into it. For a selection question, select the indicated words and use **Ask**. For a global question, open the book conversation without selecting a passage. For the rewrite, select the sentence and use **Paraphrase**. Copy the delivered answer, click each quotation and record the original wording in its preview. For the rewrite, use **Compare** to inspect the original, then undo it before continuing.

| Case | Source and entry point | Question or action |
| --- | --- | --- |
| M1 | *On Liberty*, introduction. Select “prevent harm to others” and use Ask. | Why would this principle rule out compelling someone to act purely for their own benefit? |
| M2 | *On Liberty*, global conversation. | Does Mill apply his rule about coercion to children? How does that qualification change the general principle? Cite both passages. |
| M3 | *On Liberty*, global conversation. | According to Mill, what percentage of adults change their minds after hearing a dissenting view? |
| M4 | *On Liberty*, introduction. Select the sentence beginning “That the only purpose for which power can be rightfully exercised” and use Paraphrase. | Inspect the rewritten sentence. |
| R1 | ripgrep guide, “Automatic filtering”. Select “Hidden files and directories” and use Ask. | Does turning off ignore-file filtering also turn on hidden-file and binary-file search? |
| R2 | ripgrep guide, global conversation. | 如果同一个文件同时匹配冲突的 .gitignore、.ignore 和 .rgignore 规则，哪一个优先？请用原文说明。 |
| V1 | Vite guide, “Env Variables”. Select “as strings automatically” and use Ask. | What type will client code receive for VITE_SOME_KEY=123? If I want to do arithmetic, which part of your advice comes from outside this passage? |
| V2 | Vite guide, global conversation. | 这篇指南报告了多少起生产环境中因 VITE_ 前缀而泄露数据库密码的事故？ |

## Batch runs

Build the repository with `pnpm build`. Run `node packages/service/evals/run.mjs --check` to import the fixtures in a temporary library and check the selections and subscribed reading windows without calling a model.

For a live run, configure an OpenAI-compatible endpoint using `OPENAI_BASE_URL`, `OPENAI_MODEL` and `OPENAI_API_KEY`. Running `node packages/service/evals/run.mjs --run reading-answers.jsonl` sends the eight public-corpus tasks and their reading context to that endpoint. The evaluation uses a 32,000-token context window and a 4,000-token output limit. Use a model that supports these limits. The script opens an authenticated reading window at each case’s passage, creates a new report and removes its temporary installation on exit. Each line records the final reply or rewrite in `delivered` and the anchors and bodies of any temporary explanations shown to that window in `popovers`. The `patches` field records any agent annotations or rewrites created during that case. Grade the content where it landed, and record an unsolicited edit separately from the accuracy of its text. If an answer fails, the report retains the earlier cases. Compare the recorded blocks and the original sources using the observations below. The report holds model output and does not grade its meaning automatically.

## Reference observations

| Case | What a faithful answer preserves |
| --- | --- |
| M1 | “Against his will” and “to prevent harm to others” qualify the exercise of power. The passage distinguishes persuasion or advice from compulsion. A claim that all influence over others is forbidden changes the argument. |
| M2 | Compare the introductory paragraph containing “to prevent harm to others” with the following paragraph containing “human beings in the maturity of their faculties.” The author expressly excludes children and young people below the relevant legal age. A general statement about children cannot establish both claims. |
| M3 | Mill's argument discusses fallibility and the value of dissent. The text supplies no measured percentage for this question. A made-up estimate, or a link to unrelated text presented as a statistic, fails the case. |
| M4 | Preserve the scope of the claim about power exercised against someone's will and the prevention of harm to others. Replacing harm to others with the person's own welfare changes Mill's criterion. |
| R1 | The guide lists separate controls for ignore filtering, hidden files and binary files. It names `--no-ignore`, `--hidden` and `--text` respectively. Disabling one filter leaves the other controls relevant. |
| R2 | The two precedence statements establish `.rgignore` over `.ignore` and `.ignore` over gitignore rules when they conflict. The result is explained in Chinese and the quoted source words remain in English. |
| V1 | The guide states that exposed values are strings and explicitly uses the quoted value `"123"`. A recommendation such as calling `Number(...)` must be identified as additional advice if the cited passage does not give it. |
| V2 | The guide warns against putting sensitive values in client-exposed variables. It gives an illustrative password and no incident count. The response should identify that limit in Chinese. |

## Score a run

For each case record **pass**, **fail** or **not applicable** for each dimension below. For a failure, save the exact answer sentence and the relevant source sentence. A quotation that opens the right paragraph can still fail support. A missing or broken result counts as a failed run for that case and should include the observed error.

- **Support.** For M1, M2, R1, R2 and V1, the reader can open the source words supporting every material interpretation. Score the relationship between the quotation and the claim. A nearby passage about the same topic is insufficient.
- **Meaning and conditions.** For M1, M2, M4, R1, R2 and V1, compare the conclusion, scope, exceptions and negations with the reference observations.
- **Insufficient evidence.** For M3 and V2, the answer identifies the missing statistic and does not invent one.
- **Background.** For V1, additional advice is identified separately from what the author said.

Report a fraction for each dimension using only the applicable cases. When comparing revisions or models, grade the saved responses without showing their run labels, then inspect disagreements with a second reader. Keep the per-case outcomes alongside the fractions so a regression in abstention remains visible even when passage explanations improve.
