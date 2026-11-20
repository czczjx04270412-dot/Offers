import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { InterviewLearningHandoffSchema } from "../lib/learning-handoff-schema";
import { buildLearningHandoff } from "../lib/learning-handoff";
import { SessionViewSchema } from "../lib/session";

const destination = new URL("../../../docs/contracts/", import.meta.url);
mkdirSync(destination, { recursive: true });
const schema = {
  ...z.toJSONSchema(InterviewLearningHandoffSchema, {
    target: "draft-2020-12",
  }),
  $id: "urn:knowvia:interview-learning:1.0",
  title: "KNOWVIA interview learning handoff 1.0",
};
writeFileSync(
  new URL("interview-learning-v1.schema.json", destination),
  JSON.stringify(schema, null, 2) + "\n",
);
const fixture = JSON.parse(
  readFileSync(
    new URL("../test/fixtures/interview-review.json", import.meta.url),
    "utf8",
  ),
);
writeFileSync(
  new URL("interview-learning-v1.example.json", destination),
  JSON.stringify(
    buildLearningHandoff(SessionViewSchema.parse(fixture)),
    null,
    2,
  ) + "\n",
);
console.log(`Exported learning contract to ${fileURLToPath(destination)}`);
