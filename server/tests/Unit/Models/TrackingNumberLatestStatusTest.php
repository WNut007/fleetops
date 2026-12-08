<?php

use Fleetbase\FleetOps\Models\TrackingNumber;
use Illuminate\Database\ConnectionResolver;
use Illuminate\Database\Eloquent\Model as EloquentModel;
use Illuminate\Database\SQLiteConnection;

/**
 * Two steps of one stop in the same second (a driver's "arrived" right after "enroute") share
 * created_at: the latest status must be the later insert, else the stop reads its previous step and
 * GET next offers that step again.
 */
test('the latest status breaks a same-second tie by the later insert', function () {
    $previous   = EloquentModel::getConnectionResolver();
    $connection = new SQLiteConnection(new PDO('sqlite::memory:'));
    $resolver   = new ConnectionResolver(['default' => $connection, 'mysql' => $connection]);
    $resolver->setDefaultConnection('mysql');
    EloquentModel::setConnectionResolver($resolver);

    try {
        $orders = (new TrackingNumber())->status()->getQuery()->getQuery()->orders;
    } finally {
        if ($previous) {
            EloquentModel::setConnectionResolver($previous);
        } else {
            EloquentModel::unsetConnectionResolver();
        }
    }

    expect(array_map(fn (array $order) => [$order['column'], $order['direction']], $orders))
        ->toBe([['created_at', 'desc'], ['id', 'desc']]);
});
