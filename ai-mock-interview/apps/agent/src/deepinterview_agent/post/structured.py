"""Retry malformed scoring output without retrying provider failures."""

from __future__ import annotations

from json import JSONDecodeError
from typing import TYPE_CHECKING, TypeVar

from pydantic import BaseModel, ValidationError

if TYPE_CHECKING:
    from ..core.deps import Deps


T = TypeVar("T", bound=BaseModel)


async def complete_score_json(
    deps: Deps, *, system: str, user: str, schema: type[T],
) -> T:
    try:
        return await deps.llm.complete_json(system=system, user=user, schema=schema)
    except (JSONDecodeError, ValidationError):
        return await deps.llm.complete_json(
            system=(
                system + "\nReturn only a JSON instance containing the requested data. "
                "Do not output the schema itself. For arrays of strings, combine each "
                "item's details into one plain string, never a nested object."
            ),
            user=user,
            schema=schema,
        )
