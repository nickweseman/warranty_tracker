export function BuildFooter() {
  const sha = typeof __BUILD_SHA__ === 'string' && __BUILD_SHA__ ? __BUILD_SHA__ : 'dev';
  return (
    <footer className="build-footer" aria-label="Build information">
      <span>Build {sha}</span>
    </footer>
  );
}
