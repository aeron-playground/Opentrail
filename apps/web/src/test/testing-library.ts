import { afterEach, setDefaultTimeout } from "bun:test";
import { cleanup, configure } from "@testing-library/react";

// Loaded after happy-dom: Testing Library binds to the document when it is imported.
// A busy computer can need more than the usual second to show something, and 5 for a whole test.
configure({ asyncUtilTimeout: 4_000 });
setDefaultTimeout(20_000);

afterEach(() => {
  cleanup();
});
