{
  const root = document.querySelector('#scalar-reference');
  if (globalThis.Scalar?.createApiReference) {
    root.replaceChildren();
    // The API reference is always dark, matching the page header.
    globalThis.Scalar.createApiReference(root, {
      url: '/docs/json',
      darkMode: true,
      forceDarkModeState: 'dark',
      hideDarkModeToggle: true,
      hideClientButton: false,
      withDefaultFonts: false,
      telemetry: false,
      persistAuth: false,
    });
  } else {
    root.classList.add('scalar-fallback');
    root.setAttribute('role', 'alert');
    root.textContent = 'A referência interativa está indisponível. Consulte o contrato OpenAPI no link acima.';
  }
}
