import logging
import openai
from babeldoc.translator.translator import BaseTranslator

logger = logging.getLogger(__name__)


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
        self.add_cache_impact_parameters("model", model)
        self.add_cache_impact_parameters("form", form)
        self.client = openai.OpenAI(
            base_url=base_url,
            api_key=api_key or "no-key",
            timeout=timeout,
        )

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
            return content.strip() if content else text
        except Exception as exc:
            logger.warning("PLaMo translation failed, falling back to original text: %s", exc)
            return text
