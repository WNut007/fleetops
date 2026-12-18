<?php

namespace Fleetbase\FleetOps\Support\OrderConfig\Templates;

/**
 * Transport with installation at the stops that carry an installation job. A stop without one is
 * collected or delivered as usual. The steps are decided per stop, from `stop.role` and
 * `stop.installation`.
 */
class InstallationTemplate extends Template
{
    public const KEY = 'delivery-installation';

    protected string $key         = self::KEY;
    protected string $name        = 'ส่ง + ติดตั้ง';
    protected string $description = 'Delivery with installation at the stop: photos before and after, the crew, and the customer\'s acceptance.';

    public function attributes(): array
    {
        $install = static::atStop(['stop.installation' => 'yes']);
        $photos  = fn (string $stage, int $min) => ['stage' => $stage, 'min' => $min];

        return [
            'description' => $this->description,
            'tags'        => ['transport', 'delivery', 'installation'],
            'entities'    => [],
            'meta'        => [],
            'flow'        => [
                'created'    => static::activity('created', 'Order Created', 'New order was created.', ['dispatched']),
                'dispatched' => static::activity('dispatched', 'Order Dispatched', 'Order has been dispatched.', ['started']),
                'started'    => static::activity('started', 'Order Started', 'Order has been started', ['enroute']),
                'enroute'    => static::activity('enroute', 'Driver Enroute', 'Driver is en-route.', ['arrived']),
                'arrived'    => static::activity('arrived', 'Driver Arrived', 'Driver has arrived at the stop.', ['delivered', 'picked_up', 'completed', 'failed']),
                'picked_up'  => static::activity('picked_up', 'Picked Up', 'The goods were picked up.', [], true, [], [
                    'logic' => static::atStop(['stop.role' => 'pickup']),
                ]),
                'completed'  => static::activity('completed', 'Order Completed', 'Order has been completed.', [], true, [], [
                    'logic' => static::atStop(['stop.role' => 'dropoff', 'stop.installation' => 'no']),
                ]),
                'delivered'  => static::activity('delivered', 'Goods Delivered', 'The goods were handed over for installation.', ['installing', 'failed'], false, [], [
                    'logic'          => $install,
                    'require_photos' => $photos('before', 1),
                ]),
                'installing' => static::activity('installing', 'Installing', 'Installation has started.', ['installed', 'failed'], false, [], [
                    'logic'        => $install,
                    'require_crew' => true,
                ]),
                'installed'  => static::activity('installed', 'Installed', 'Installation is finished.', ['accepted', 'accepted_with_notes'], false, [], [
                    'logic'          => $install,
                    'require_photos' => $photos('after', 2),
                ]),
                'accepted'   => static::activity('accepted', 'Accepted By Customer', 'The customer accepted the installation.', [], true, [], [
                    'logic'          => $install,
                    'require_pod'    => true,
                    'pod_method'     => 'signature',
                    'require_fields' => ['accepted_by_name'],
                ]),
                'accepted_with_notes' => static::activity('accepted_with_notes', 'Accepted With Notes', 'The customer accepted the installation with remarks.', [], true, [], [
                    'logic'          => $install,
                    'require_photos' => $photos('problem', 1),
                    'require_fields' => ['note'],
                ]),
                // Closes the stop too, so the driver can go on and the order can finish
                'failed'     => static::activity('failed', 'Installation Failed', 'The installation could not be done.', [], true, [], [
                    'logic'          => $install,
                    'require_photos' => $photos('problem', 1),
                    'require_fields' => ['reason_code'],
                ]),
            ],
        ];
    }

    /** Flow logic: every given fact of the stop must match. */
    protected static function atStop(array $facts): array
    {
        return [[
            'type'       => 'and',
            'conditions' => array_map(
                fn (string $field, string $value) => ['field' => $field, 'operator' => 'equal', 'value' => $value],
                array_keys($facts),
                array_values($facts)
            ),
        ]];
    }
}
