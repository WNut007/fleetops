/**
 * Reloads a record that came from a compact list payload (meta._index_resource, e.g. the live
 * map's drivers and their vehicles) so a page shows and saves the full record. A full record is
 * returned as is.
 *
 * @param {Model} record
 * @return {Promise<Model>}
 */
export default async function reloadIndexResource(record) {
    if (record?.meta?._index_resource && typeof record.reload === 'function') {
        await record.reload();
    }

    return record;
}
