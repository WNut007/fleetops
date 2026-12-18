<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Installation work carried by an order stop: one job per stop, and the crew that did it.
 */
return new class extends Migration {
    public function up(): void
    {
        Schema::create('installation_jobs', function (Blueprint $table) {
            $table->increments('id');
            $table->uuid('uuid')->unique();
            $table->string('public_id', 191)->nullable()->unique();
            $table->uuid('company_uuid')->nullable();
            $table->uuid('order_uuid')->index();
            // null: the drop-off of a single-drop order, which has no waypoint record
            $table->uuid('waypoint_uuid')->nullable()->index();
            $table->uuid('contractor_vendor_uuid')->nullable()->index();
            $table->enum('job_type', ['install', 'remove', 'repair'])->default('install');
            $table->json('items')->nullable();
            $table->dateTime('scheduled_at')->nullable();
            $table->string('status', 32)->default('pending');
            $table->dateTime('started_at')->nullable();
            $table->dateTime('finished_at')->nullable();
            $table->string('failed_reason_code', 64)->nullable();
            $table->text('failed_note')->nullable();
            $table->string('accepted_by_name')->nullable();
            $table->uuid('accepted_signature_proof_uuid')->nullable();
            $table->text('notes')->nullable();
            $table->timestamps();
            $table->softDeletes();

            $table->index(['company_uuid', 'status', 'scheduled_at'], 'installation_jobs_company_status_scheduled_idx');
        });

        Schema::create('installation_crew', function (Blueprint $table) {
            $table->increments('id');
            $table->uuid('uuid')->unique();
            $table->uuid('installation_job_uuid')->index();
            $table->string('name');
            $table->string('role', 32)->default('technician');
            $table->uuid('vendor_uuid')->nullable()->index();
            $table->uuid('driver_uuid')->nullable()->index();
            $table->boolean('present')->default(false);
            $table->timestamps();
            $table->softDeletes();
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('installation_crew');
        Schema::dropIfExists('installation_jobs');
    }
};
