<?php

namespace Fleetbase\FleetOps\Reporting\Definition;

use Fleetbase\FleetOps\Reporting\ReportContext;
use Fleetbase\FleetOps\Reporting\ReportText;
use Illuminate\Database\ConnectionInterface;
use Illuminate\Database\Query\Builder;

/**
 * A report-specific filter (customer, vehicle type, status...). Every filter is a multi-select: the
 * value is a list of option values and an empty list means "all".
 */
class Filter
{
    /** @var array<int, array{value: string, label: string}>|\Closure */
    protected array|\Closure $options = [];

    /** @var \Closure(Builder, array<int, string>, ReportContext): void */
    protected \Closure $apply;

    public string $labelKey;

    public function __construct(public readonly string $key, ?string $labelKey = null)
    {
        $this->labelKey = $labelKey ?? 'filter.' . $key;
        $this->apply    = fn () => null;
    }

    public static function make(string $key, ?string $labelKey = null): self
    {
        return new self($key, $labelKey);
    }

    /**
     * @param array<int, array{value: string, label: string}>|\Closure(ConnectionInterface, ReportContext): array $options
     */
    public function options(array|\Closure $options): self
    {
        $this->options = $options;

        return $this;
    }

    /** Restrict the base query to rows whose column is one of the chosen values. */
    public function whereIn(string $column): self
    {
        $this->apply = fn (Builder $query, array $values) => $query->whereIn($column, $values);

        return $this;
    }

    /** @param \Closure(Builder, array<int, string>, ReportContext): void $apply */
    public function using(\Closure $apply): self
    {
        $this->apply = $apply;

        return $this;
    }

    public function apply(Builder $query, mixed $value, ReportContext $context): void
    {
        $values = $this->normalize($value);
        if ($values === []) {
            return;
        }

        ($this->apply)($query, $values, $context);
    }

    /** @return array<int, string> */
    public function normalize(mixed $value): array
    {
        $values = is_array($value) ? $value : (is_string($value) && $value !== '' ? explode(',', $value) : []);

        return array_values(array_unique(array_filter(array_map(fn ($v) => trim((string) $v), $values), fn ($v) => $v !== '')));
    }

    /** @return array<int, array{value: string, label: string}> */
    public function resolveOptions(ConnectionInterface $connection, ReportContext $context): array
    {
        $options = $this->options instanceof \Closure ? ($this->options)($connection, $context) : $this->options;

        return array_values(array_map(fn ($option) => ['value' => (string) $option['value'], 'label' => (string) $option['label']], $options));
    }

    public function toArray(ConnectionInterface $connection, ReportContext $context): array
    {
        return [
            'key'     => $this->key,
            'label'   => ReportText::get($this->labelKey, [], $context->locale),
            'options' => $this->resolveOptions($connection, $context),
        ];
    }
}
