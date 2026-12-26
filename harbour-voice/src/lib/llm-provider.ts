/**
 * OpenAI-compatible LLM provider for streaming tool-calling.
 */

export interface LLMMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
  name?: string;
}

export interface ToolCall {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
}

export interface Tool {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export interface LLMStreamChunk {
  type: 'text' | 'tool_call' | 'done';
  text?: string;
  tool_calls?: ToolCall[];
}

export interface LLMConfig {
  apiKey: string;
  model: string;
  baseUrl?: string | undefined;
}

export class LLMProvider {
  private abortController: AbortController | null = null;

  constructor(private config: LLMConfig) {}

  /**
   * Streams a chat completion with tool calling support.
   * Yields text deltas and complete tool calls.
   */
  async *stream(
    messages: LLMMessage[],
    tools: Tool[]
  ): AsyncGenerator<LLMStreamChunk> {
    this.abortController = new AbortController();
    const baseUrl = this.config.baseUrl ?? 'https://api.openai.com/v1';
    const url = `${baseUrl}/chat/completions`;

    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${this.config.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: this.config.model,
        messages,
        tools,
        stream: true,
      }),
      signal: this.abortController.signal,
    });

    if (!response.ok) {
      const text = await response.text().catch(() => 'Unknown error');
      throw new Error(`LLM API error (${response.status}): ${text}`);
    }

    if (!response.body) {
      throw new Error('No response body from LLM');
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    const pendingToolCalls = new Map<number, ToolCall>();

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';

        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed || trimmed === 'data: [DONE]') continue;
          if (!trimmed.startsWith('data: ')) continue;

          const data = trimmed.slice(6);
          let parsed: unknown;
          try {
            parsed = JSON.parse(data);
          } catch {
            continue;
          }

          if (!parsed || typeof parsed !== 'object') continue;
          const chunk = parsed as Record<string, unknown>;
          const choices = chunk['choices'];
          if (!Array.isArray(choices) || choices.length === 0) continue;

          const choice = choices[0];
          if (!choice || typeof choice !== 'object') continue;
          const delta = (choice as Record<string, unknown>)['delta'];
          if (!delta || typeof delta !== 'object') continue;

          const deltaObj = delta as Record<string, unknown>;

          // Text delta
          if (typeof deltaObj['content'] === 'string' && deltaObj['content']) {
            yield { type: 'text', text: deltaObj['content'] };
          }

          // Tool call deltas
          if (Array.isArray(deltaObj['tool_calls'])) {
            for (const tcDelta of deltaObj['tool_calls']) {
              if (!tcDelta || typeof tcDelta !== 'object') continue;
              const tc = tcDelta as Record<string, unknown>;
              const index = typeof tc['index'] === 'number' ? tc['index'] : 0;

              if (!pendingToolCalls.has(index)) {
                pendingToolCalls.set(index, {
                  id: '',
                  type: 'function',
                  function: { name: '', arguments: '' },
                });
              }

              const pending = pendingToolCalls.get(index);
              if (!pending) continue;

              if (typeof tc['id'] === 'string') {
                pending.id = tc['id'];
              }

              if (tc['function'] && typeof tc['function'] === 'object') {
                const func = tc['function'] as Record<string, unknown>;
                if (typeof func['name'] === 'string') {
                  pending.function.name += func['name'];
                }
                if (typeof func['arguments'] === 'string') {
                  pending.function.arguments += func['arguments'];
                }
              }
            }
          }

          // Check for finish_reason
          const finishReason = (choice as Record<string, unknown>)['finish_reason'];
          if (finishReason === 'tool_calls' || finishReason === 'stop') {
            if (pendingToolCalls.size > 0) {
              const completedToolCalls = Array.from(pendingToolCalls.values()).filter(
                tc => tc.id && tc.function.name
              );
              if (completedToolCalls.length > 0) {
                yield { type: 'tool_call', tool_calls: completedToolCalls };
              }
              pendingToolCalls.clear();
            }
            if (finishReason === 'stop') {
              yield { type: 'done' };
            }
          }
        }
      }
    } finally {
      reader.releaseLock();
      this.abortController = null;
    }
  }

  /**
   * Aborts the current streaming request.
   */
  abort(): void {
    this.abortController?.abort();
    this.abortController = null;
  }
}
