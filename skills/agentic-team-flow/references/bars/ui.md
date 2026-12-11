# UI bar

## Build
- The spec is the packet, the UI spec or the linked Figma frame. Read a Figma frame through a Figma MCP server when your session has one (`get_design_context`, `get_screenshot`, `get_variable_defs`).
- The project's design-system components and tokens first (PrimeVue: check the API with a PrimeVue MCP server when your session has one, `get_component`, `validate_usage`); a new component only when no composition works. No raw colour or size values.
- Loading, empty, error and disabled states are real; errors reach the user, never the void.
- Accessibility: semantic elements, labels, a full keyboard path, managed focus in dialogs, AA contrast.
- User-facing copy goes through the project's i18n. Routes and heavy components load lazily.

## Review
- Screen differs from the spec or frame; raw colour or size instead of a token.
- A state missing: loading, empty, error, disabled.
- Unlabelled control, keyboard trap, lost focus, contrast under AA.
- Hard-coded copy, needless re-render, long list without virtualisation, bundle growth.
