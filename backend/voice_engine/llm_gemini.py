"""Gemini streaming LLM (ported from valu-e-nable). Yields text pieces, then token usage."""

from dataclasses import dataclass

from google import genai
from google.genai import types

from .config import secret


@dataclass
class LLMChunk:
    text: str = ''
    input_tokens: int | None = None
    output_tokens: int | None = None


class GeminiLLM:
    def __init__(self, cfg: dict):
        self.client = genai.Client(api_key=secret('LLM_API_KEY'), http_options=types.HttpOptions(api_version='v1beta')).aio
        self.model = cfg.get('model', 'gemini-2.5-flash')
        self.max_output_tokens = int(cfg.get('max_output_tokens', 512))
        self.thinking_budget = cfg.get('thinking_budget')

    async def stream(self, messages: list[dict]):
        system, conversation = [], []
        for m in messages:
            if m['role'] == 'system':
                system.append(m['content'])
            elif m['role'] == 'assistant':
                conversation.append({'role': 'model', 'parts': [{'text': m['content']}]})
            else:
                conversation.append({'role': 'user', 'parts': [{'text': m['content']}]})

        config = types.GenerateContentConfig(
            max_output_tokens=self.max_output_tokens,
            system_instruction='\n'.join(system) if system else None,
            # 0 = no "thinking" before the first token (faster replies); empty = model default
            thinking_config=types.ThinkingConfig(thinking_budget=int(self.thinking_budget)) if self.thinking_budget is not None else None,
        )
        stream = await self.client.models.generate_content_stream(model=self.model, contents=conversation, config=config)

        input_tokens = output_tokens = None
        async for piece in stream:
            usage = getattr(piece, 'usage_metadata', None)
            if usage is not None:
                input_tokens = usage.prompt_token_count
                output_tokens = usage.candidates_token_count
            if piece.text:
                yield LLMChunk(text=piece.text)
        yield LLMChunk(input_tokens=input_tokens, output_tokens=output_tokens)

    async def reply(self, messages: list[dict]) -> str:
        """The whole answer as one string (text chat: nothing to time, so no need to hand out pieces)."""
        pieces = [chunk.text async for chunk in self.stream(messages) if chunk.text]
        return ''.join(pieces).strip()

    async def close(self) -> None:
        await self.client.aclose()
