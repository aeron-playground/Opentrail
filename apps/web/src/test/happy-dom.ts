import { GlobalRegistrator } from "@happy-dom/global-registrator";

// Loaded before any test file, so window and document exist when components import.
GlobalRegistrator.register({ url: "http://localhost:5173/" });

// A failed check prints what it got. For an element that was the whole page: 800 MB of log.
Object.defineProperty(Node.prototype, Symbol.for("nodejs.util.inspect.custom"), {
  value(this: Node) {
    return this instanceof Element ? this.outerHTML.slice(0, 300) : this.nodeName;
  },
});
