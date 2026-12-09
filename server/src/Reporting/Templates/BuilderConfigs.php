<?php

namespace Fleetbase\FleetOps\Reporting\Templates;

/**
 * Builder reports (core `query_config`) that start a user's own copy of a standard report.
 *
 * The builder can only select columns of one report-schema table (plus its relationships), so a copy
 * carries the template's base table and the columns that exist there; computed template columns (stops,
 * weight from entities, km per litre...) are not available in the builder.
 */
class BuilderConfigs
{
    /**
     * @param string[] $columns    columns of the table in the report schema
     * @param string   $dateColumn the column the copy's date range applies to
     */
    public static function table(string $table, array $columns, string $dateColumn): array
    {
        return [
            'table'      => ['name' => $table],
            'columns'    => array_map(fn ($name) => ['name' => $name], $columns),
            'conditions' => [],
            'sortBy'     => [['column' => ['name' => $dateColumn], 'direction' => 'desc']],
            'groupBy'    => [],
            'date_column'=> $dateColumn,
        ];
    }

    public static function orders(array $columns, string $dateColumn): array
    {
        return static::table('orders', $columns, $dateColumn);
    }
}
