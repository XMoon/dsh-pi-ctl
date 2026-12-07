import { createRequire } from 'node:module'
import semver from 'semver'
import { SDK, manifest } from './discovery.js'
import { CliError, inputError } from './errors.js'

export const registry = 'https://registry.npmjs.org/'
const dshPackage = '@deepseek-ai/dsh'
const matrixRoot = 'https://raw.githubusercontent.com/XMoon/dsh-pi-tui/'
type Release = {
  name: string
  version: string
  dist: { tarball: string }
  engines?: { node?: string; dsh?: string }
  peerDependencies?: Record<string, string>
  peerDependenciesMeta?: Record<string, { optional?: boolean }>
}
type Packument = { 'dist-tags': Record<string, string>; versions: Record<string, Release> }
type Row = { dshFrom: string; tui?: string; versions: string[] }
type Matrix = { current: { since: string; upgradeDsh: string }; matrix: Row[] }
type Runtime = { dshAnchor: string; dshVersion: string; nodeVersion: string }

async function fetchJson<T>(url: string, signal: AbortSignal, allowMissing = false): Promise<T | undefined> {
  const response = await fetch(url, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
    headers: { accept: 'application/json' },
  })
  if (response.status === 404 && allowMissing) return undefined
  if (!response.ok) throw new CliError('CTL_RELEASE_QUERY', `Release metadata request failed: HTTP ${response.status} (${url})`)
  return await response.json() as T
}

function published(pack: Packument, version: string): Release {
  const release = pack.versions?.[version]
  if (!semver.valid(version) || release?.version !== version || release.name !== SDK ||
      typeof release.dist?.tarball !== 'string' || !release.dist.tarball.startsWith(registry)) {
    throw new CliError('CTL_RELEASE_METADATA', `No verified npm release of ${SDK}@${version}`)
  }
  return release
}

async function releaseMatrix(version: string, signal: AbortSignal, allowMissing = false) {
  const tag = (semver.prerelease(version) ? 'next-v' : 'v') + version
  const matrix = await fetchJson<Matrix>(matrixRoot + tag + '/src/dsh-compat-matrix.json', signal, allowMissing)
  if (matrix === undefined) return undefined
  if (matrix.current?.since !== version || !semver.valid(matrix.current.upgradeDsh) ||
      !Array.isArray(matrix.matrix) || matrix.matrix.length === 0 ||
      matrix.matrix.some((row, i, rows) => !semver.valid(row.dshFrom) ||
        (i > 0 && !semver.gt(row.dshFrom, rows[i - 1]!.dshFrom)) ||
        !Array.isArray(row.versions) || row.versions.some(v => !semver.valid(v)) ||
        (row.tui !== undefined && !semver.valid(row.tui) && !/^\d+\.\d+$/.test(row.tui)))) {
    throw new CliError('CTL_RELEASE_METADATA', `Invalid compatibility matrix for ${tag}`)
  }
  return matrix
}

function rowFor(matrix: Matrix, dsh: string): Row | undefined {
  return matrix.matrix.find((row, index, rows) => semver.gte(dsh, row.dshFrom) &&
    (rows[index + 1] === undefined || semver.lt(dsh, rows[index + 1]!.dshFrom)) && row.versions.includes(dsh))
}

function matchesLine(version: string, line: string | undefined): boolean {
  if (line === undefined) return false
  return semver.valid(line) ? version === line :
    semver.prerelease(version) === null && semver.major(version) + '.' + semver.minor(version) === line
}

function manifestProblems(release: Release, runtime: Runtime): string[] {
  const problems: string[] = []
  if (release.engines?.node && !semver.satisfies(runtime.nodeVersion, release.engines.node)) {
    problems.push(`Node ${runtime.nodeVersion} does not satisfy ${release.engines.node}`)
  }
  if (release.engines?.dsh && !semver.satisfies(runtime.dshVersion, release.engines.dsh, { includePrerelease: true })) {
    problems.push(`DSH ${runtime.dshVersion} does not satisfy ${release.engines.dsh}`)
  }
  const req = createRequire(runtime.dshAnchor)
  for (const [name, range] of Object.entries(release.peerDependencies ?? {})) {
    if (!name.startsWith('@deepseek-ai/')) continue // Non-runtime peers are owned by the package manager.
    let peer
    try { peer = manifest(req.resolve(name + '/package.json')) }
    catch {
      if (!release.peerDependenciesMeta?.[name]?.optional) problems.push(`Required DSH peer unavailable: ${name}`)
      continue
    }
    if (peer.name !== name || typeof peer.version !== 'string' || !semver.satisfies(peer.version, range) ||
        (name.startsWith('@deepseek-ai/dsh-') && peer.version !== runtime.dshVersion)) {
      problems.push(`Installed peer ${name}@${peer.version ?? 'unknown'} does not match runtime/range ${range}`)
    }
  }
  return problems
}

export async function compatibility(runtime: Runtime, requested: string | undefined, signal: AbortSignal) {
  if (!semver.valid(runtime.dshVersion) || !semver.valid(runtime.nodeVersion)) {
    throw new CliError('CTL_RELEASE_METADATA', 'Installed runtime version is not a valid semver')
  }
  const pack = (await fetchJson<Packument>(registry + encodeURIComponent(SDK), signal))!
  const latest = pack['dist-tags']?.latest
  if (!latest) throw new CliError('CTL_RELEASE_METADATA', 'npm latest tag is unavailable')
  published(pack, latest)
  if (semver.prerelease(latest)) throw new CliError('CTL_RELEASE_METADATA', 'The npm latest tag is not a stable release; stable compatibility cannot be established')
  const stable = (await releaseMatrix(latest, signal))!
  const selected = requested === undefined ? latest : semver.valid(requested) ? requested : pack['dist-tags']?.[requested]
  if (!selected) throw inputError(`Unknown release version or npm dist-tag: ${JSON.stringify(requested)}`)
  published(pack, selected)
  const authoritative = selected === latest ? stable : await releaseMatrix(selected, signal, true)
  const matrix = authoritative ?? stable
  const row = rowFor(matrix, runtime.dshVersion)
  const historicalRow = rowFor(stable, runtime.dshVersion)
  let candidates: string[] = []
  if (requested !== undefined) {
    if (matchesLine(selected, row?.tui) && (authoritative !== undefined || matchesLine(selected, historicalRow?.tui))) candidates = [selected]
  } else if (row?.tui) {
    candidates = Object.keys(pack.versions).filter(v => semver.valid(v) && matchesLine(v, row.tui) && semver.lte(v, latest))
      .sort(semver.rcompare)
  }
  const checked = candidates.map(version => ({ version, problems: manifestProblems(published(pack, version), runtime) }))
  const match = checked.find(candidate => candidate.problems.length === 0) ?? checked[0]
  const target = match?.version
  const problems = match?.problems ??
    [`No published compatible ${requested === undefined ? 'PiTUI release' : 'requested release'} for DSH ${runtime.dshVersion}`]
  // Verify the recommendation as a release fact, not a command to execute.
  const recommended = stable.current.upgradeDsh
  if (semver.lt(runtime.dshVersion, recommended)) {
    const release = await fetchJson<{ name: string; version: string }>(registry + encodeURIComponent(dshPackage) + '/' + recommended, signal, true)
    if (release?.name !== dshPackage || release.version !== recommended) {
      throw new CliError('CTL_RELEASE_METADATA', `Recommended DSH ${recommended} is not verified as published`)
    }
  }
  return {
    dshVersion: runtime.dshVersion, nodeVersion: runtime.nodeVersion,
    latest, target: target ?? null, matrixVersion: matrix.current.since,
    recommendedDsh: recommended, upgradeDshRecommended: semver.lt(runtime.dshVersion, recommended),
    historical: target !== undefined && target !== latest && requested === undefined,
    compatible: problems.length === 0, problems,
    nativeCompatibility: 'not-verified' as const,
  }
}
