import { MockLanguageModelV4 } from 'ai/test';

/**
 * A pretend language model that plays a fixed script: each model step either
 * calls tools or says text. Lets the tests check everything around the model
 * (tools, rules, History, sessions) without a key and without randomness.
 */
export type Step = { call: Array<[tool: string, input?: Record<string, unknown>]> } | { say: string } | { fail: string };

const usage = {
  inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 5, text: 5, reasoning: undefined },
};

export function scriptedModel(steps: Step[]) {
  const seen: { system: string; toolResults: Array<{ tool: string; output: unknown }> }[] = [];
  let i = 0;
  let callN = 0;
  const model = new MockLanguageModelV4({
    doGenerate: async (options) => {
      const prompt = options.prompt as Array<{ role: string; content: unknown }>;
      const system = prompt.filter((m) => m.role === 'system').map((m) => String(m.content)).join('\n');
      const toolResults = prompt.filter((m) => m.role === 'tool').flatMap((m) =>
        (m.content as Array<{ type: string; toolName: string; output: unknown }>).filter((c) => c.type === 'tool-result').map((c) => ({ tool: c.toolName, output: c.output })));
      seen.push({ system, toolResults });
      const step = steps[i++];
      if (!step) throw new Error(`script ran out at model step ${i}`);
      if ('fail' in step) throw new Error(step.fail);
      if ('say' in step) {
        return { content: [{ type: 'text', text: step.say }], finishReason: { unified: 'stop', raw: undefined }, usage, warnings: [] };
      }
      return {
        content: step.call.map(([toolName, input]) => ({ type: 'tool-call' as const, toolCallId: `call-${++callN}`, toolName, input: JSON.stringify(input ?? {}) })),
        finishReason: { unified: 'tool-calls', raw: undefined }, usage, warnings: [],
      };
    },
  });
  return { model, seen, done: () => i === steps.length };
}

/** The output of the last tool result the model saw (the JSON the tool returned). */
export function lastToolOutput(seen: ReturnType<typeof scriptedModel>['seen']): Record<string, unknown> {
  const r = seen.at(-1)!.toolResults.at(-1)!.output as { type: string; value: Record<string, unknown> };
  return r.value ?? (r as unknown as Record<string, unknown>);
}
