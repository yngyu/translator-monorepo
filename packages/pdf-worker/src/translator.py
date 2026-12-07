import logging
import threading

import openai
from babeldoc.translator.translator import BaseTranslator

logger = logging.getLogger(__name__)


class _TranslationFailed(Exception):
    """Raised internally to prevent BaseTranslator.translate() from caching fallback text."""


class PlamoTranslator(BaseTranslator):
    """Dedicated BabelDOC translator adapter for PLaMo-3-Translate via OpenAI-compatible API.

    Raises NotImplementedError in do_llm_translate() so BabelDOC uses its native
    machine-translation mode and passes only clean source text (with formula
    placeholders like <b1>) rather than generic chat-LLM system instructions.
    """

    name = "plamo-translate"

    def __init__(
        self,
        lang_in: str,
        lang_out: str,
        base_url: str,
        api_key: str,
        model: str,
        form: str = "polite",
        ignore_cache: bool = False,
        timeout: float = 90.0,
    ):
        super().__init__(lang_in, lang_out, ignore_cache)
        self.model = model
        self.form = form
        self._stats_lock = threading.Lock()
        self.total_calls = 0
        self.api_success_count = 0
        self.api_failure_count = 0
        self.last_error: str | None = None
        self.add_cache_impact_parameters("model", model)
        self.add_cache_impact_parameters("form", form)
        self.client = openai.OpenAI(
            base_url=base_url,
            api_key=api_key or "no-key",
            timeout=timeout,
        )

    def translate(self, text, ignore_cache=False, rate_limit_params: dict | None = None):
        has_text = bool(text and text.strip())
        if has_text:
            with self._stats_lock:
                self.total_calls += 1
        try:
            return super().translate(text, ignore_cache=ignore_cache, rate_limit_params=rate_limit_params)
        except _TranslationFailed as exc:
            with self._stats_lock:
                self.api_failure_count += 1
                self.last_error = str(exc)
            logger.warning("PLaMo translation failed, falling back to original text without caching: %s", exc)
            return text

    def do_llm_translate(self, text: str | None, rate_limit_params: dict | None = None):
        raise NotImplementedError

    def do_translate(self, text: str, rate_limit_params: dict | None = None) -> str:
        if not text or not text.strip():
            return text
        try:
            resp = self.client.chat.completions.create(
                model=self.model,
                temperature=0.0,
                messages=[
                    {
                        "role": "system",
                        "content": f"[plamo-translate]\ntarget_lang={self.lang_out}\nform={self.form}",
                    },
                    {"role": "user", "content": text},
                ],
            )
            content = resp.choices[0].message.content
            if not content or not content.strip():
                raise _TranslationFailed("Empty response from PLaMo API")
            with self._stats_lock:
                self.api_success_count += 1
            return content.strip()
        except _TranslationFailed:
            raise
        except Exception as exc:
            raise _TranslationFailed(str(exc)) from exc
