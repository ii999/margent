# Margent reading interaction

Design and verify the primary experience in the document. A reader should be able to select a passage and choose an intent such as **Explain** or **Background** without composing a question, specifying a component or describing a layout. The reader knows what they need help with and may have no particular presentation in mind.

Use the selection, surrounding source and reading context to let the model decide how to explain the material. The result can be a few words, prose, or an interaction when it helps. Let the reader's typography, column width and pagination govern the layout. Keep the original readable and the addition identifiable and reversible.

Model the operation around the reading intent, its source anchor and the resulting document change. Keep chat available for optional discussion. A prompted conversation that names the desired widget does not demonstrate the primary reading experience. Test and demonstrate ordinary selection actions on real source material.

See [the project design](docs/README.md#core-idea) and [in-place operations](docs/interaction-patterns.md#1-in-place-operations-on-a-selection).

## Reading models

Use Gemini 4 Carbon (`gemini-4-carbon`) by default. Prefer GPT-6.2 Sol (`gpt-6.2-sol`) for GPT evaluations. Do not run new tests with Argon or Terra. Keep the reading format and prompts shared across providers, and respect the reader's explicit model choice.
