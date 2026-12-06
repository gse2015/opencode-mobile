const assert = require("node:assert/strict")
const test = require("node:test")
const { setKotlinDaemonJvmArgs, KEY, VALUE, COMMENT } = require("./withKotlinMemory")

test("setKotlinDaemonJvmArgs appends the property when absent", () => {
  const props = [
    { type: "property", key: "android.useAndroidX", value: "true" },
    { type: "empty" },
  ]
  const out = setKotlinDaemonJvmArgs(props)
  const i = out.findIndex((p) => p.type === "property" && p.key === KEY)
  assert.notEqual(i, -1)
  assert.equal(out[i].value, VALUE)
  // preceded by the explanatory comment
  assert.equal(out[i - 1].type, "comment")
  assert.equal(out[i - 1].value, COMMENT)
  // existing entries untouched
  assert.equal(out[0], props[0])
})

test("setKotlinDaemonJvmArgs updates in place when present (idempotent)", () => {
  const props = [{ type: "property", key: KEY, value: "-Xmx1g" }]
  const out = setKotlinDaemonJvmArgs(props)
  assert.equal(out.length, 1)
  assert.equal(out[0].value, VALUE)
  // running again changes nothing
  assert.deepEqual(setKotlinDaemonJvmArgs(out), out)
})

test("value is a plain jvm-args string (no trailing newline — the writer joins lines)", () => {
  assert.equal(VALUE, "-Xmx2g -XX:MaxMetaspaceSize=1g")
  assert.doesNotMatch(VALUE, /\n/)
})
