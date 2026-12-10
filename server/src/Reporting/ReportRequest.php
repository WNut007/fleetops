<?php

namespace Fleetbase\FleetOps\Reporting;

/**
 * What the user asked for on top of the template: filter values, grouping, sort, page and the columns
 * they chose to see (the same columns are exported).
 */
class ReportRequest
{
    public const PER_PAGE_OPTIONS = [25, 50, 100];
    public const DEFAULT_PER_PAGE = 50;

    public readonly int $perPage;
    public readonly int $page;
    public readonly string $direction;

    /**
     * @param array<string, mixed> $filters
     * @param string[]|null        $columns null = the template's visible columns
     */
    public function __construct(
        public readonly array $filters = [],
        public readonly ?string $grouping = null,
        public readonly ?string $sort = null,
        ?string $direction = null,
        int $page = 1,
        int $perPage = self::DEFAULT_PER_PAGE,
        public readonly ?array $columns = null,
    ) {
        $this->page      = max(1, $page);
        $this->perPage   = in_array($perPage, self::PER_PAGE_OPTIONS, true) ? $perPage : self::DEFAULT_PER_PAGE;
        $this->direction = strtolower((string) $direction) === 'desc' ? 'desc' : 'asc';
    }

    public static function fromArray(array $input): self
    {
        $columns = $input['columns'] ?? null;
        if (is_string($columns)) {
            $columns = array_filter(explode(',', $columns));
        }

        return new self(
            filters: is_array($input['filters'] ?? null) ? $input['filters'] : [],
            grouping: isset($input['group_by']) && $input['group_by'] !== '' ? (string) $input['group_by'] : null,
            sort: isset($input['sort']) && $input['sort'] !== '' ? (string) $input['sort'] : null,
            direction: $input['direction'] ?? null,
            page: (int) ($input['page'] ?? 1),
            perPage: (int) ($input['per_page'] ?? self::DEFAULT_PER_PAGE),
            columns: is_array($columns) ? array_values(array_map('strval', $columns)) : null,
        );
    }

    /**
     * The request as stored in a preset or a queued export (same keys fromArray() reads). Filter
     * values are kept as strings only.
     */
    public function toArray(): array
    {
        $filters = [];
        foreach ($this->filters as $key => $values) {
            if (!is_string($key) || !preg_match('/^[a-z0-9_]{1,64}$/', $key)) {
                continue;
            }
            $values = array_slice(array_values(array_filter(array_map(fn ($v) => is_scalar($v) ? mb_substr((string) $v, 0, 191) : null, (array) $values), fn ($v) => $v !== null && $v !== '')), 0, 500);
            if ($values) {
                $filters[$key] = $values;
            }
        }

        return [
            'filters'   => $filters,
            'group_by'  => $this->grouping,
            'sort'      => $this->sort,
            'direction' => $this->direction,
            'page'      => $this->page,
            'per_page'  => $this->perPage,
            'columns'   => $this->columns,
        ];
    }
}
