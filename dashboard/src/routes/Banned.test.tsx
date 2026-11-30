import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import Banned from "./Banned";

test("a previously restricted client can return through the normal console access check", () => {
  const markup = renderToStaticMarkup(
    createElement(MemoryRouter, { initialEntries: ["/banned"], basename: "/" },
      createElement(Banned)),
  );

  expect(markup).toMatch(/<a\b[^>]*href="\/"[^>]*>/);
});
