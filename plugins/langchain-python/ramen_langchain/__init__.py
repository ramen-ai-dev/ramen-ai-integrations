"""
ramen ai LangChain integration — pre-execution semantic firewall callback handler.

Intercepts tool calls pre-execution, evaluates the serialized tool definition
and input against the ramen ai PaaS evaluation API, and raises
:exc:`RamenSafetyException` to halt the LangChain execution chain on a
BLOCKED verdict.

Quick start::

    from ramen_langchain import RamenSafetyCallbackHandler, RamenSafetyException

    handler = RamenSafetyCallbackHandler(
        api_key=os.environ["RAMEN_API_KEY"],
        bundle_ids=["ramen__shield_core_it"],
        provider_key=os.environ.get("OPENAI_API_KEY"),  # BYOK: required on Evaluation Access
    )
    agent_executor.invoke({"input": prompt}, config={"callbacks": [handler]})

Without an API key, use the keyless trial (10 evaluations per day per network)::

    from ramen_ai import RamenClient

    handler = RamenSafetyCallbackHandler(
        client=RamenClient.trial(),
        bundle_ids=["ramen__shield_core_it"],
    )
"""

from .exceptions import RamenSafetyException
from .handler import RamenSafetyCallbackHandler

__all__ = ["RamenSafetyCallbackHandler", "RamenSafetyException"]
__version__ = "0.1.0"
